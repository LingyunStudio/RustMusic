use crate::models::{LyricLine, Word};

pub struct Parsed {
    pub synced: bool,
    pub lines: Vec<LyricLine>,
}

/// 解析 LRC 文本：支持多时间标签、[offset:...] 元数据、增强 LRC 的
/// 逐字标签 <mm:ss.xx>（yrc 转换后同样落成该格式）
pub fn parse(text: &str) -> Parsed {
    parse_lrc(text, true)
}

pub fn parse_online(text: &str) -> Parsed {
    parse_lrc(text, false)
}

fn parse_lrc(text: &str, bilingual: bool) -> Parsed {
    let mut out: Vec<LyricLine> = Vec::new();
    let mut offset_ms: i64 = 0;

    for raw in text.lines() {
        let mut rest = raw.trim();
        let mut times: Vec<u64> = Vec::new();

        loop {
            if !rest.starts_with('[') {
                break;
            }
            let Some(close) = rest.find(']') else { break };
            let tag = &rest[1..close];
            if let Some(t) = parse_time_tag(tag) {
                times.push(t);
                rest = rest[close + 1..].trim_start();
                continue;
            }
            if let Some(v) = tag.strip_prefix("offset:") {
                offset_ms = v.trim().parse::<i64>().unwrap_or(0);
                rest = rest[close + 1..].trim_start();
                continue;
            }
            // 其他元数据标签（[ti:] [ar:] 等）：跳过标签本身
            rest = rest[close + 1..].trim_start();
            break;
        }

        let (content, words) = parse_word_tags(rest);
        let content = content.trim().to_string();
        if times.is_empty() {
            // 无时间标签的内容行（纯文本歌词），元数据行内容通常带冒号被保留——仍展示无妨
            if !content.is_empty() {
                out.push(LyricLine {
                    time_ms: None,
                    text: content,
                    words: None,
                    trans: None,
                });
            }
        } else {
            let adj = |t: u64| -> u64 {
                let v = t as i64 + offset_ms;
                v.max(0) as u64
            };
            let words = words.map(|ws| {
                ws.into_iter()
                    .map(|w| Word {
                        start_ms: adj(w.0),
                        end_ms: adj(w.1),
                        text: w.2,
                    })
                    .collect::<Vec<_>>()
            });
            for t in times {
                out.push(LyricLine {
                    time_ms: Some(adj(t)),
                    text: content.clone(),
                    words: words.clone(),
                    trans: None,
                });
            }
        }
    }

    out.sort_by_key(|l| l.time_ms.unwrap_or(u64::MAX));
    if bilingual {
        fold_same_timestamp_translations(&mut out);
    }
    let synced = out.iter().any(|l| l.time_ms.is_some());
    Parsed { synced, lines: out }
}

/// 标准双语本地 `.lrc` 合并：同一毫秒时间戳相邻的两行（首行原文 + 次行译文）自动折成
/// `LyricLine.trans`，让网易云/QQ/音乐标签工具导出的双语本地 LRC 直接支持双行排版与「译」开关。
fn fold_same_timestamp_translations(lines: &mut Vec<LyricLine>) {
    if lines.len() < 2 {
        return;
    }
    let mut merged: Vec<LyricLine> = Vec::with_capacity(lines.len());
    for line in lines.drain(..) {
        if let Some(prev) = merged.last_mut() {
            if prev.time_ms.is_some()
                && prev.time_ms == line.time_ms
                && prev.trans.is_none()
                && line.words.is_none()
                && !prev.text.is_empty()
            {
                let trimmed = line.text.trim();
                if trimmed.is_empty() || trimmed == "//" {
                    continue;
                }
                if line.text != prev.text {
                    prev.trans = Some(line.text);
                    continue;
                }
            }
        }
        merged.push(line);
    }
    *lines = merged;
}

/// 解析增强 LRC 的逐字标签：形如 [00:01.00]<00:01.00>你<00:01.50>好
/// 返回 (去标签文本, 逐字 (start, end, text) 列表)；无逐字标签时 words = None。
/// end 时间 = 下一字的 start；末尾字暂用 start+600ms，调用方按行时长兜底修正。
fn parse_word_tags(s: &str) -> (String, Option<Vec<(u64, u64, String)>>) {
    if !s.contains('<') {
        return (s.to_string(), None);
    }
    let mut text = String::with_capacity(s.len());
    let mut words: Vec<(u64, u64, String)> = Vec::new();
    let mut i = 0usize;
    while i < s.len() {
        if s[i..].starts_with('<') {
            if let Some((t, consumed)) = parse_time_prefix(&s[i + 1..]) {
                let j = i + 1 + consumed; // '>' 之后
                                          // 字文本：到下一个 '<' 为止
                let k = s[j..].find('<').map(|p| j + p).unwrap_or(s.len());
                let word = &s[j..k];
                text.push_str(word);
                words.push((t, t, word.to_string()));
                i = k;
                continue;
            }
        }
        // 非标签处的普通字符；孤立成对的 <...>（非时间）整段剥除
        if s[i..].starts_with('<') {
            if let Some(gt) = s[i..].find('>') {
                i += gt + 1;
                continue;
            }
        }
        let ch = s[i..].chars().next().unwrap();
        text.push(ch);
        i += ch.len_utf8();
    }
    if words.is_empty() {
        return (text, None);
    }
    // 回填 end：下一字起始；末尾字给 start+600ms 占位
    for w in 0..words.len() {
        if w + 1 < words.len() {
            words[w].1 = words[w + 1].0;
        } else {
            words[w].1 = words[w].0 + 600;
        }
    }
    (text, Some(words))
}

/// "mm:ss.xx" 开头解析为毫秒；返回 (毫秒, 消费到 '>' 后的字符数)
fn parse_time_prefix(s: &str) -> Option<(u64, usize)> {
    let close = s.find('>')?;
    let t = parse_time_tag(&s[..close])?;
    // 消费：close+1 个字符（含 '>')
    Some((t, close + 1))
}

// ---------- yrc / QRC 逐字歌词 → 增强 LRC ----------

/// yrc（网易云）/ QRC（QQ）逐字歌词 → 增强 LRC。
/// yrc/QRC 行格式（真实数据字节级实测）：
///   [行起始ms,行持续ms](字起始ms,字持续ms[,0])字(…)字…
/// 时间元组在字**前面**，配它**后面**的文本段：首元组起始=行首、
/// 末元组结束=行尾（30 行真实 yrc 统计：元组数=字数、行首/行尾
/// 偏差全为 0，元组精确铺满整行）。此前按"元组配前面文本"解析，
/// 等于每个字都用下一个字的时间点亮——高亮滞后一字、行首空拍、
/// 行末字被当作"无元组的尾巴字"拉伸到行尾，逐字歌词整体不准。
/// 元数据行（元信息 JSON：{"t":ms,"c":[...]}、[t:0] 等）跳过。
/// 单行解析失败只丢弃该行，一行坏不拖累整首。
/// 无法解析出任何歌词行时返回 None（调用方回落行级 LRC）。
pub fn yrc_to_enhanced_lrc(yrc: &str) -> Option<String> {
    let mut out = String::new();
    for line in yrc.lines() {
        let line = line.trim().trim_start_matches('\u{feff}');
        if line.is_empty() || line.starts_with('{') {
            // JSON 元数据行（v1 端点的 {"t":..,"c":[..]} 格式）不进歌词
            continue;
        }
        // 单行解析：任何畸形行（未闭合括号、非数字时间、纯文本行）只丢弃
        // 该行——与 KRC 版行为一致，一行坏不拖累整首逐字歌词降级行级
        if let Some(lrc) = yrc_line_to_enhanced(line) {
            out.push_str(&lrc);
        }
    }
    if out.is_empty() {
        return None;
    }
    Some(out)
}

/// 解析 YRC 字元组 `(start,dur[,ext...])`：仅当括号内前两段均为纯数字且无多余非数字段时视为时间戳
fn parse_yrc_tuple(s: &str) -> Option<(u64, u64, usize)> {
    let rp = s.find(')')?;
    let inner = &s[1..rp];
    let mut parts = inner.split(',');
    let ws = parts.next()?.trim().parse::<u64>().ok()?;
    let wd = parts.next()?.trim().parse::<u64>().ok()?;
    // 容忍可选第三/第四纯数字扩展字段，拒绝普通括号文本如 `(feat. xxx)` / `(Live)`
    for extra in parts {
        if extra.trim().parse::<u64>().is_err() {
            return None;
        }
    }
    Some((ws, wd, rp))
}

/// 单条 yrc/QRC 歌词行 → 一行增强 LRC（含换行）；解析失败返回 None（跳过该行）
fn yrc_line_to_enhanced(line: &str) -> Option<String> {
    let rest = line.strip_prefix('[')?;
    let close = rest.find(']')?;
    let header: Vec<&str> = rest[..close].split(',').collect();
    if header.len() < 2 {
        return None;
    }
    let line_start: u64 = header[0].trim().parse().ok()?;
    // 行持续仅作行头格式校验：逐字元组自带起止，行尾时间无需使用
    header[1].trim().parse::<u64>().ok()?;
    let words_raw = &rest[close + 1..];

    // 扫描整行：收集所有合法 `(start,dur[,...])` 词元组位置，
    // 两个合法元组之间的全部内容（包括 `(Live)` / `(feat. xxx)` 等普通括号）都作为该词文本保留
    let mut tuples: Vec<(usize, usize, u64, u64)> = Vec::new();
    let mut scan = 0usize;
    while let Some(rel) = words_raw[scan..].find('(') {
        let lp = scan + rel;
        if let Some((ws, wd, rel_rp)) = parse_yrc_tuple(&words_raw[lp..]) {
            let rp = lp + rel_rp;
            tuples.push((lp, rp, ws, wd));
            scan = rp + 1;
        } else {
            scan = lp + 1;
        }
    }
    if tuples.is_empty() {
        return None;
    }

    let mut body = String::new();
    for (idx, &(_, rp, ws, wd)) in tuples.iter().enumerate() {
        let start = rp + 1;
        let end = tuples
            .get(idx + 1)
            .map(|&(next_lp, _, _, _)| next_lp)
            .unwrap_or(words_raw.len());
        // 仅去换行符，保留英文等逐词之间的空格（全角/英文单词间隔不可剥除）
        let text = words_raw[start..end].trim_matches(['\r', '\n']);
        if !text.is_empty() {
            let cs = fmt_lrc_time(ws);
            let ce = fmt_lrc_time(ws + wd);
            body.push_str(&format!("<{cs}>{text}<{ce}>"));
        }
    }
    if body.is_empty() {
        return None;
    }
    let ls = fmt_lrc_time(line_start);
    Some(format!("[{ls}]{body}\n"))
}

/// KRC（酷狗逐字歌词）→ 增强 LRC。KRC 行格式（解密解压后）：
///   [行起始ms,行持续ms]<字起始ms,字持续ms,0>字<字起始,字持续,0>字…
/// 与 yrc/QRC 相反，时间元组跟在字**前面**（尖括号包裹）；头部另有
/// [ti:]/[ar:]/[offset:0] 等元数据行（带冒号），逐行跳过。
/// 注意：krcs 线上下载数据的**字时间是相对行首的偏移**（多首歌 × 全部
/// 候选实测），字起始需加回行起始才是绝对毫秒——与 yrc/QRC 的绝对
/// 字时间不同。漏加的话每行词时间都落在 0~行时长 的小窗里，前端按
/// 绝对播放进度比对会把整行瞬间判为已唱完，逐词染色失效。
/// 无法解析出任何歌词行时返回 None（调用方回落行级 LRC）。
pub fn krc_to_enhanced_lrc(krc: &str) -> Option<String> {
    let mut out = String::new();
    if let Some(offset) = krc
        .lines()
        .map(str::trim)
        .find(|line| line.starts_with("[offset:"))
    {
        out.push_str(offset);
        out.push('\n');
    }
    let mut has_words = false;
    for line in krc.lines() {
        let line = line.trim().trim_start_matches('\u{feff}');
        if line.is_empty() {
            continue;
        }
        // 元数据行：[ti:xxx] / [offset:0] —— 冒号形式，跳过
        let Some(rest) = line.strip_prefix('[') else {
            continue;
        };
        let Some(close) = rest.find(']') else {
            continue;
        };
        let header = &rest[..close];
        let (h0, h1) = match header.split_once(',') {
            Some((a, b)) => (a.trim(), b.trim()),
            None => continue, // 无逗号 = 元数据行
        };
        let Ok(line_start) = h0.parse::<u64>() else {
            continue;
        };
        // 行持续时长仅作行头格式校验（词时间是行内偏移，转换后无需行尾时间）
        let Ok(_) = h1.parse::<u64>() else { continue };
        let body = &rest[close + 1..];

        // 游标扫描：<s,d[,x]>text 段；元组在字前面
        let mut words: Vec<(u64, u64, String)> = Vec::new();
        let mut cursor = 0usize;
        while let Some(lt) = body[cursor..].find('<') {
            let lp = cursor + lt;
            let Some(rp) = body[lp..].find('>') else {
                break;
            };
            let times: Vec<&str> = body[lp + 1..lp + rp].split(',').collect();
            if times.len() < 2 {
                break;
            }
            let (Ok(ws), Ok(wd)) = (
                times[0].trim().parse::<u64>(),
                times[1].trim().parse::<u64>(),
            ) else {
                break;
            };
            // 字文本：到下一个 '<' 或行尾
            let start = lp + rp + 1;
            let end = body[start..]
                .find('<')
                .map(|p| start + p)
                .unwrap_or(body.len());
            let text = &body[start..end];
            if !text.is_empty() {
                // 字时间是行内偏移，加回行起始才是绝对毫秒（见函数注释）
                words.push((line_start + ws, line_start + ws + wd, text.to_string()));
            }
            cursor = end;
        }
        if words.is_empty() {
            continue;
        }
        has_words = true;
        let mut body = String::new();
        for (ws, we, text) in words {
            body.push_str(&format!(
                "<{}>{}<{}>",
                fmt_lrc_time(ws),
                text,
                fmt_lrc_time(we)
            ));
        }
        out.push_str(&format!("[{}]{body}\n", fmt_lrc_time(line_start)));
    }
    if !has_words {
        None
    } else {
        Some(out)
    }
}

/// 从酷狗 KRC 解密文本的 `[language:<base64>]` 元数据头提取逐行官方中文译文。
/// KRC language JSON 结构：`{ "content": [ { "type": 1, "lyricContent": [["译文1"], ["译文2"], ...] } ] }`
/// 其中 `type == 1` 为意译翻译，`type == 0` 为罗马音/音译。
pub fn krc_extract_translations(krc: &str) -> Option<Vec<String>> {
    use base64::Engine;
    for line in krc.lines() {
        let line = line.trim().trim_start_matches('\u{feff}');
        let Some(rest) = line.strip_prefix("[language:") else {
            continue;
        };
        let Some(b64) = rest.strip_suffix(']') else {
            continue;
        };
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .ok()?;
        let v: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
        let arr = v.get("content")?.as_array()?;
        let trans_obj = arr
            .iter()
            .find(|item| item.get("type").and_then(|t| t.as_i64()) == Some(1))?;
        let rows = trans_obj.get("lyricContent")?.as_array()?;
        let lines: Vec<String> = rows
            .iter()
            .map(|r| {
                r.as_array()
                    .map(|parts| {
                        parts
                            .iter()
                            .filter_map(|p| p.as_str())
                            .collect::<Vec<_>>()
                            .join("")
                            .trim()
                            .to_string()
                    })
                    .unwrap_or_default()
            })
            .collect();
        if lines.iter().any(|s| !s.is_empty() && s != "//") {
            // 译文包含空白时间行的占位。过滤和排序时同时移动对应译文。
            let rows: Vec<_> = krc
                .lines()
                .filter_map(|line| {
                    let line = line.trim().trim_start_matches('\u{feff}');
                    let (start, duration) =
                        line.strip_prefix('[')?.split_once(']')?.0.split_once(',')?;
                    duration.trim().parse::<u64>().ok()?;
                    Some((start.trim().parse::<u64>().ok()?, line))
                })
                .collect();
            let indexed = rows.len() == lines.len();
            let mut kept = Vec::new();
            for (i, (start, row)) in rows.into_iter().enumerate() {
                if krc_to_enhanced_lrc(row).is_some() {
                    let idx = if indexed { i } else { kept.len() };
                    kept.push((start, lines.get(idx).cloned().unwrap_or_default()));
                }
            }
            kept.sort_by_key(|v| v.0);
            return Some(kept.into_iter().map(|(_, line)| line).collect());
        }
        return None;
    }
    None
}

/// 将按行号一一对应的译文列表（如酷狗 KRC `[language:...]`）附加到已解析的同步歌词行。
pub fn attach_translation_lines(parsed: &mut Parsed, trans_lines: &[String]) {
    let mut idx = 0usize;
    for line in parsed.lines.iter_mut() {
        if line.time_ms.is_none() {
            continue;
        }
        if let Some(tr) = trans_lines.get(idx) {
            let trimmed = tr.trim();
            if !trimmed.is_empty() && trimmed != "//" {
                line.trans = Some(trimmed.to_string());
            }
        }
        idx += 1;
    }
}

/// 把行级翻译（标准 LRC：[mm:ss.xx]文本）按时间就近合并进歌词行。
/// 翻译与原文出自同一来源打点，时间戳通常严格一致；±800ms 容差兜底
/// 逐字行头与翻译行的取整差。每条翻译只消费一次，就近优先。
/// 过滤 QQ 音乐常见的 `//` 无译文占位行。
pub fn attach_translations(parsed: &mut Parsed, trans: &str) {
    if trans.trim().is_empty() {
        return;
    }
    // 译文本身是单语 LRC，不可按双语本地歌词折叠同时间戳次行，避免丢弃双行/合唱第二句译文
    let mut cand: Vec<(u64, String)> = parse_online(trans)
        .lines
        .into_iter()
        .filter_map(|l| l.time_ms.map(|t| (t, l.text)))
        .filter(|(_, t)| {
            let s = t.trim();
            !s.is_empty() && s != "//"
        })
        .collect();
    cand.sort_by_key(|(t, _)| *t);
    for line in parsed.lines.iter_mut() {
        let Some(lt) = line.time_ms else { continue };
        let best = cand
            .iter()
            .enumerate()
            .filter(|(_, (t, _))| t.abs_diff(lt) <= 800)
            .min_by_key(|(_, (t, _))| t.abs_diff(lt))
            .map(|(i, _)| i);
        if let Some(i) = best {
            line.trans = Some(cand.remove(i).1);
        }
    }
}

/// 将解析后的歌词行导出为标准双语 LRC 文本（译文与原文同时间戳相邻输出，
/// 可被本地 `.lrc` 导出、下载内嵌标签与主流播放器直接识别）。
pub fn lines_to_lrc(lines: &[LyricLine]) -> String {
    let mut out = String::new();
    for line in lines {
        if let Some(ms) = line.time_ms {
            let total_cs = ms / 10;
            let cs = total_cs % 100;
            let total_sec = total_cs / 100;
            let sec = total_sec % 60;
            let min = total_sec / 60;
            out.push_str(&format!("[{min:02}:{sec:02}.{cs:02}]{}\n", line.text));
            if let Some(tr) = line.trans.as_deref().filter(|s| !s.trim().is_empty()) {
                out.push_str(&format!("[{min:02}:{sec:02}.{cs:02}]{tr}\n"));
            }
        } else {
            out.push_str(&line.text);
            out.push('\n');
        }
    }
    out
}

/// 毫秒 → LRC 时间 mm:ss.cc（百分秒，yrc/QRC 原始精度 10ms）
pub fn fmt_lrc_time(ms: u64) -> String {
    let csec = ms / 10;
    format!("{}:{:02}.{:02}", csec / 6000, (csec / 100) % 60, csec % 100)
}

/// [mm:ss] / [mm:ss.xx] / [mm:ss.xxx] / [mm:ss:xx] → 毫秒
fn parse_time_tag(tag: &str) -> Option<u64> {
    let (mm, rest) = tag.split_once(':')?;
    let minutes: i64 = mm.trim().parse().ok()?;
    if minutes < 0 {
        return None;
    }
    let rest = rest.trim();
    // 兼容两冒号格式 [mm:ss:xx]（部分旧工具导出的百分秒/毫秒格式）
    let normalized = if let Some((ss, frac)) = rest.split_once(':') {
        format!("{}.{}", ss.trim(), frac.trim())
    } else {
        rest.replace(',', ".")
    };
    let secs: f64 = normalized.parse().ok()?;
    if !(0.0..60.0).contains(&secs) {
        return None;
    }
    Some((minutes as f64 * 60_000.0 + secs * 1000.0).round() as u64)
}

/// 同步读取本地曲目的已有歌词（DB 手动/自动缓存 → 同目录 `.lrc` → 音频内嵌标签，不联网）。
/// 供 `monitor` 与 `commands::lyrics` 共享，避免基础设施层反向调用命令层。
pub(crate) fn load_local_lyrics_sync(
    db: &parking_lot::Mutex<rusqlite::Connection>,
    track_id: i64,
    path: &str,
) -> Option<crate::models::LyricsPayload> {
    use lofty::prelude::*;
    let tid = track_id.to_string();
    if let Some(json) = crate::db::get_lyrics_cache(&db.lock(), "local_manual", &tid) {
        if let Ok(p) = serde_json::from_str::<crate::models::LyricsPayload>(&json) {
            if !p.lines.is_empty() {
                return Some(p);
            }
        }
    }
    let lyric_info = crate::db::get_track_lyric_info(&db.lock(), track_id);
    if let Some((_, lrc_opt, _, _, _)) = lyric_info {
        if let Some(lrc_path) = lrc_opt {
            if let Some(text) =
                crate::fs_util::read_text_file_decoded(std::path::Path::new(&lrc_path))
            {
                let p = parse(&text);
                if !p.lines.is_empty() {
                    return Some(crate::models::LyricsPayload::new(p.synced, p.lines));
                }
            }
        }
    }
    let sidecar = std::path::Path::new(path).with_extension("lrc");
    if sidecar.exists() {
        if let Some(text) = crate::fs_util::read_text_file_decoded(&sidecar) {
            let p = parse(&text);
            if !p.lines.is_empty() {
                return Some(crate::models::LyricsPayload::new(p.synced, p.lines));
            }
        }
    }
    if let Ok(tagged) = crate::library::read_from_path(path) {
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(text) = tag.get_string(&lofty::tag::ItemKey::Lyrics) {
                let p = parse(text);
                if !p.lines.is_empty() {
                    return Some(crate::models::LyricsPayload::new(p.synced, p.lines));
                }
            }
        }
    }
    if let Some(json) = crate::db::get_lyrics_cache(&db.lock(), "local_auto", &tid) {
        if let Ok(p) = serde_json::from_str::<crate::models::LyricsPayload>(&json) {
            if !p.lines.is_empty() {
                return Some(p);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enhanced_lrc_word_tags() {
        let line = "[00:01.00]<00:01.00>你<00:01.50>好<00:02.00>呀";
        let p = parse(line);
        assert_eq!(p.lines.len(), 1);
        let l = &p.lines[0];
        assert_eq!(l.text, "你好呀");
        let ws = l.words.as_ref().expect("words");
        assert_eq!(ws.len(), 3);
        assert_eq!(
            (ws[0].start_ms, ws[0].end_ms, ws[0].text.as_str()),
            (1000, 1500, "你")
        );
        assert_eq!((ws[1].start_ms, ws[1].end_ms), (1500, 2000));
        assert_eq!(ws[2].end_ms, 2600); // 末尾字 start+600 兜底
    }

    #[test]
    fn plain_lrc_no_words() {
        let p = parse("[00:10.00]普通歌词");
        assert_eq!(p.lines[0].text, "普通歌词");
        assert!(p.lines[0].words.is_none());
    }

    #[test]
    fn offset_applies_to_words() {
        let p = parse("[offset:500]\n[00:01.00]<00:01.00>你");
        let ws = p.lines[0].words.as_ref().unwrap();
        assert_eq!(ws[0].start_ms, 1500);
    }

    #[test]
    fn krc_to_enhanced() {
        // 线上 krcs 真实格式：词时间是相对行首的偏移（行首 17662，首词 0）
        let krc = "[id:$00000000$]\n[ar:测试]\n[offset:0]\n[17662,2870]<0,187,0>跟<187,234,0>着<421,234,0>希望<655,234,0>去<889,234,0>闯\n[21120,2930]<0,210,0>只<210,210,0>有";
        let out = krc_to_enhanced_lrc(krc).expect("converted");
        let p = parse(&out);
        assert!(p.synced);
        assert_eq!(p.lines.len(), 2);
        let l0 = &p.lines[0];
        // 增强-LRC 中间格式精度为 10ms（与 yrc/QRC 转换一致）
        assert_eq!(l0.time_ms, Some(17660));
        assert_eq!(l0.text, "跟着希望去闯");
        let ws = l0.words.as_ref().expect("words");
        // `<start>字<end>` 格式经 parse 会产出字与空字交替的词表（与 yrc/QRC 转换一致）
        let real: Vec<_> = ws.iter().filter(|w| !w.text.is_empty()).collect();
        assert_eq!(real.len(), 5);
        // 词时间必须加回行首成为绝对毫秒：漏加则落在 0~2870 小窗内
        assert_eq!(real[0].text, "跟");
        assert_eq!(real[0].start_ms, 17660);
        assert_eq!(real[0].end_ms, 17840); // = 下一词（着）的起始
        assert_eq!(real[2].text, "希望");
        assert_eq!(real[2].start_ms, 18080);
        assert_eq!(p.lines[1].text, "只有");
        assert_eq!(p.lines[1].words.as_ref().unwrap()[0].start_ms, 21120);
    }

    #[test]
    fn krc_all_metadata_returns_none() {
        assert!(krc_to_enhanced_lrc("[ti:歌]\n[ar:人]\n[offset:0]\n").is_none());
    }

    #[test]
    fn yrc_preserves_word_spaces() {
        let yrc = "[1000,900](1000,200,0)I (1200,300,0)love (1500,400,0)you";
        let out = yrc_to_enhanced_lrc(yrc).expect("yrc parsed");
        let p = parse(&out);
        assert_eq!(p.lines[0].text, "I love you");
    }

    #[test]
    fn yrc_preserves_parentheses() {
        let yrc = "[1000,1500](1000,500,0)Hello (Live) (1500,500,0)(合)World";
        let out = yrc_to_enhanced_lrc(yrc).expect("yrc parsed");
        let p = parse(&out);
        assert_eq!(p.lines[0].text, "Hello (Live) (合)World");
    }

    #[test]
    fn krc_empty_rows_keep_their_translation_slot_and_offset() {
        use base64::Engine;
        let lang = base64::engine::general_purpose::STANDARD
            .encode(r#"{"content":[{"type":1,"lyricContent":[["a"],["//"],["b"],["c"]]}]}"#);
        let krc = format!("[offset:120]\n[language:{lang}]\n[0,500]<0,500,0>A\n[500,500]\n[1000,500]<0,500,0>B\n[1500,500]<0,500,0>C");
        let mut parsed = parse_online(&krc_to_enhanced_lrc(&krc).unwrap());
        attach_translation_lines(&mut parsed, &krc_extract_translations(&krc).unwrap());
        assert_eq!(parsed.lines.len(), 3);
        assert_eq!(parsed.lines[1].time_ms, Some(1120));
        assert_eq!(parsed.lines[1].trans.as_deref(), Some("b"));
        assert_eq!(parsed.lines[2].trans.as_deref(), Some("c"));
        assert_eq!(parse_online("[00:01.00]A\n[00:01.00]B").lines.len(), 2);
    }

    #[test]
    fn krc_language_translation_and_bilingual_lrc() {
        use base64::Engine;
        let lang_json = r#"{"content":[{"type":0,"lyricContent":[["ro","ma"]]},{"type":1,"lyricContent":[["第一句译文"],["//"],["第三句译文"]]}],"version":1}"#;
        let b64 = base64::engine::general_purpose::STANDARD.encode(lang_json.as_bytes());
        let krc = format!(
            "[language:{b64}]\n[1000,1000]<0,500,0>Hello\n[2000,1000]<0,500,0>Interlude\n[3000,1000]<0,500,0>World\n"
        );
        let enhanced = krc_to_enhanced_lrc(&krc).expect("enhanced");
        let trans = krc_extract_translations(&krc).expect("trans");
        let mut parsed = parse(&enhanced);
        attach_translation_lines(&mut parsed, &trans);
        assert_eq!(parsed.lines[0].trans.as_deref(), Some("第一句译文"));
        assert_eq!(parsed.lines[1].trans, None); // "//" 占位符过滤
        assert_eq!(parsed.lines[2].trans.as_deref(), Some("第三句译文"));

        // 同时间戳本地双语 LRC 自动折叠为原文 + 译文
        let local_lrc = "[00:05.00]Hello world\n[00:05.00]你好世界\n[00:10.00]Bye\n[00:10.00]//\n";
        let p2 = parse(local_lrc);
        assert_eq!(p2.lines.len(), 2);
        assert_eq!(p2.lines[0].text, "Hello world");
        assert_eq!(p2.lines[0].trans.as_deref(), Some("你好世界"));
        assert_eq!(p2.lines[1].text, "Bye");

        // lines_to_lrc 导出双语 LRC 后应可无损回解析为原文 + 译文
        let exported = lines_to_lrc(&p2.lines);
        let reparsed = parse(&exported);
        assert_eq!(reparsed.lines.len(), 2);
        assert_eq!(reparsed.lines[0].text, "Hello world");
        assert_eq!(reparsed.lines[0].trans.as_deref(), Some("你好世界"));
        assert_eq!(reparsed.lines[1].text, "Bye");
        assert_eq!(reparsed.lines[1].trans, None);
    }

    #[test]
    fn attach_translations_preserves_same_timestamp_duet_lines() {
        let orig = "[00:10.00]男：第一句\n[00:10.00]女：第二句\n";
        let trans = "[00:10.00]M: Line one\n[00:10.00]F: Line two\n";
        let mut parsed = parse_online(orig);
        assert_eq!(parsed.lines.len(), 2);
        attach_translations(&mut parsed, trans);
        assert_eq!(parsed.lines[0].trans.as_deref(), Some("M: Line one"));
        assert_eq!(parsed.lines[1].trans.as_deref(), Some("F: Line two"));
    }
}
