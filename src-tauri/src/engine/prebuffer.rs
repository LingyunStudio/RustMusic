//! 只保留队列前五项的开头。单个后台线程处理最新计划，不占用切歌锁。
use super::{open_playable_source, Engine, PrefetchedSource, TrackInfo};
use crate::commands::PreloadTrack;
use rodio::Source;
use std::collections::{HashMap, VecDeque};
use std::io::{Cursor, Read};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

const SECONDS: usize = 3;
const MAX_BYTES: usize = 8 * 1024 * 1024;
type Audio = Box<dyn Source + Send>;

pub(crate) enum WarmTarget {
    File(String),
    Online(PreloadTrack),
}

impl WarmTarget {
    fn key(&self) -> String {
        match self {
            Self::File(path) => path.clone(),
            Self::Online(q) => format!(
                "{}:{}",
                q.kind.as_deref().unwrap_or_default(),
                q.online_id.as_deref().unwrap_or_default()
            ),
        }
    }
}

enum Ready {
    File {
        source: Audio,
        modified: SystemTime,
        len: u64,
    },
    Online(Head),
}

#[derive(Default)]
pub(super) struct WarmQueue {
    ready: HashMap<String, Ready>,
    pending: VecDeque<WarmTarget>,
    wanted: Vec<String>,
    running: bool,
}

impl WarmQueue {
    pub(super) fn clear(&mut self) {
        self.wanted.clear();
        self.ready.clear();
        self.pending.clear();
    }

    fn replace(&mut self, targets: Vec<WarmTarget>) {
        self.pending.clear();
        self.wanted.clear();
        for target in targets.into_iter().take(5) {
            let key = target.key();
            if self.wanted.contains(&key) {
                continue;
            }
            if !self.ready.contains_key(&key) {
                self.pending.push_back(target);
            }
            self.wanted.push(key);
        }
        self.ready.retain(|key, _| self.wanted.contains(key));
    }
}

impl Engine {
    pub(super) fn plan_warmup(self: &Arc<Self>, targets: Vec<WarmTarget>) {
        let mut queue = self.warm.lock();
        queue.replace(targets);
        if queue.running || queue.pending.is_empty() {
            return;
        }
        let engine = self.clone();
        queue.running = std::thread::Builder::new()
            .name("audio-preload".into())
            .spawn(move || loop {
                let target = {
                    let mut q = engine.warm.lock();
                    let Some(target) = q.pending.pop_front() else {
                        q.running = false;
                        return;
                    };
                    target
                };
                let key = target.key();
                let wanted = || engine.warm.lock().wanted.contains(&key);
                let result = match target {
                    WarmTarget::File(path) => prepare_file(&path, wanted),
                    WarmTarget::Online(item) => crate::commands::preload_url(&engine.app, &item)
                        .and_then(|url| {
                            Head::load(&url, item.kind.as_deref()?, item.duration_ms?, wanted)
                        })
                        .map(Ready::Online),
                };
                let mut q = engine.warm.lock();
                if q.wanted.contains(&key) {
                    if let Some(value) = result {
                        q.pending.retain(|t| t.key() != key);
                        q.ready.insert(key, value);
                    }
                }
            })
            .is_ok();
    }

    pub(super) fn take_warm_file(&self, path: &str) -> Option<Audio> {
        let Ready::File {
            source,
            modified,
            len,
        } = self.warm.lock().ready.remove(path)?
        else {
            return None;
        };
        let md = std::fs::metadata(path).ok()?;
        (md.len() == len && md.modified().ok()? == modified).then_some(source)
    }

    pub(super) fn take_head(&self, info: &TrackInfo) -> Option<Head> {
        let id = info
            .nid
            .map(|v| v.to_string())
            .or_else(|| info.qid.clone())
            .or_else(|| info.kgid.clone())?;
        let key = format!("{}:{id}", info.kind);
        let Ready::Online(head) = self.warm.lock().ready.remove(&key)? else {
            return None;
        };
        Some(head)
    }
}

fn prepare_file(path: &str, wanted: impl Fn() -> bool) -> Option<Ready> {
    let md = std::fs::metadata(path).ok()?;
    let modified = md.modified().ok()?;
    let (audio, _) = open_playable_source(path, 0).ok()?;
    let source = buffer_audio(audio, wanted)?;
    Some(Ready::File {
        source,
        modified,
        len: md.len(),
    })
}

fn sample_count(s: &dyn Source) -> usize {
    SECONDS * s.sample_rate().get() as usize * s.channels().get() as usize
}

fn buffer_audio(mut inner: Audio, wanted: impl Fn() -> bool) -> Option<Audio> {
    let count = sample_count(&*inner);
    if count > MAX_BYTES / size_of::<f32>() {
        return None;
    }
    let mut samples = Vec::with_capacity(count);
    while samples.len() < count {
        if !wanted() {
            return None;
        }
        let step = (count - samples.len()).min(16384);
        let n = samples.len();
        samples.extend(inner.by_ref().take(step));
        if samples.len() < n + step {
            break;
        }
    }
    if samples.is_empty() {
        return None;
    }
    Some(Box::new(PrefetchedSource {
        first: samples.into_iter(),
        inner,
    }))
}

/// 在线片段只留内存，正式播放重新校验服务端文件标识，不把残片当作完整缓存。
pub(super) struct Head {
    bytes: Vec<u8>,
    validator: String,
    total: u64,
}

fn request(url: &str, kind: &str) -> ureq::Request {
    let req = crate::net::shared_agent()
        .get(url)
        .set("Accept-Encoding", "identity");
    if kind == "bilibili" {
        req.set("Referer", "https://www.bilibili.com/")
            .set("User-Agent", "Mozilla/5.0")
    } else {
        req
    }
}

impl Head {
    fn load(url: &str, kind: &str, duration: u64, wanted: impl Fn() -> bool) -> Option<Self> {
        if !wanted() || duration <= 3000 {
            return None;
        }
        let resp = request(url, kind)
            .timeout(Duration::from_secs(9))
            .call()
            .ok()?;
        if resp.status() != 200 || resp.header("Content-Encoding").is_some() {
            return None;
        }
        let total = resp.header("Content-Length")?.parse::<u64>().ok()?;
        let validator = resp
            .header("ETag")
            .filter(|s| s.starts_with('"'))?
            .to_owned();
        let mut input = resp.into_reader();
        let mut bytes = Vec::new();
        // 解码器不支持片段探测时不继续下载整首歌。最多再留 256 KiB 给标签和变码率帧。
        let estimate = total
            .saturating_mul(3000)
            .div_ceil(duration)
            .min(MAX_BYTES as u64) as usize;
        if estimate >= MAX_BYTES {
            return None;
        }
        let limit = estimate
            .saturating_mul(2)
            .saturating_add(256 * 1024)
            .min(total.saturating_sub(1) as usize)
            .min(MAX_BYTES);
        // 先按平均码率估计，变码率/带大标签的文件再按实际解码帧补读。
        let mut goal = estimate.max(16384).min(limit);
        while goal > bytes.len() {
            while bytes.len() < goal {
                if !wanted() {
                    return None;
                }
                let step = (goal - bytes.len()).min(32768);
                let off = bytes.len();
                bytes.resize(off + step, 0);
                input.read_exact(&mut bytes[off..]).ok()?;
            }
            if covers_start(&bytes) || bytes.len() == limit {
                break;
            }
            goal = (goal + (goal / 4).clamp(4096, 65536)).min(limit);
        }
        if bytes.is_empty() || bytes.len() as u64 == total {
            return None;
        }
        Some(Self {
            bytes,
            total,
            validator,
        })
    }

    pub(super) fn resume(self, url: &str, kind: &str) -> Option<(Vec<u8>, ureq::Response)> {
        let start = self.bytes.len();
        let response = request(url, kind)
            .set("Range", &format!("bytes={start}-"))
            .set("If-Range", &self.validator)
            .timeout(Duration::from_secs(600))
            .call()
            .ok()?;
        if response.status() == 200 {
            return Some((Vec::new(), response));
        }
        let range = format!("bytes {start}-{}/{}", self.total - 1, self.total);
        if response.status() != 206
            || response.header("Content-Range")? != range
            || response.header("ETag")? != self.validator
            || response.header("Content-Encoding").is_some()
            || response.header("Content-Length")?.parse::<u64>().ok()? != self.total - start as u64
        {
            return None;
        }
        Some((self.bytes, response))
    }
}

fn covers_start(bytes: &[u8]) -> bool {
    let Ok(mut decoder) = rodio::Decoder::builder()
        .with_data(Cursor::new(bytes.to_vec()))
        .with_seekable(false)
        .build()
    else {
        return false;
    };
    let count = sample_count(&decoder);
    decoder.nth(count - 1).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};

    fn samples(n: usize) -> Audio {
        Box::new(rodio::buffer::SamplesBuffer::new(
            rodio::ChannelCount::new(2).unwrap(),
            rodio::SampleRate::new(44100).unwrap(),
            (0..n).map(|i| i as f32).collect::<Vec<_>>(),
        ))
    }

    #[test]
    fn exactly_three_seconds_then_continue_without_gaps() {
        let count = 44100 * 2 * 3;
        let source = buffer_audio(samples(count + 211), || true).unwrap();
        assert_eq!(source.current_span_len(), Some(count));
        assert!(source.eq((0..count + 211).map(|i| i as f32)));
        assert_eq!(buffer_audio(samples(20), || true).unwrap().count(), 20);
        assert!(buffer_audio(samples(count), || false).is_none());
        let mut seek = buffer_audio(samples(count + 211), || true).unwrap();
        seek.try_seek(Duration::from_secs(1)).unwrap();
        assert_eq!(seek.next(), Some(88200.0));
    }

    #[test]
    fn replan_keeps_only_wanted_files_and_bounds_work() {
        let mut q = WarmQueue::default();
        q.replace((0..8).map(|i| WarmTarget::File(i.to_string())).collect());
        assert_eq!(q.pending.len(), 5);
        q.ready.insert(
            "1".into(),
            Ready::File {
                source: samples(2),
                modified: SystemTime::now(),
                len: 2,
            },
        );
        q.replace(vec![
            WarmTarget::File("1".into()),
            WarmTarget::File("2".into()),
            WarmTarget::File("2".into()),
        ]);
        assert_eq!(q.ready.len(), 1);
        assert_eq!(q.pending.len(), 1);
        q.replace(vec![]);
        assert!(q.pending.is_empty() && q.ready.is_empty());
    }

    #[test]
    fn validated_http_prefix_and_tail_recreate_the_input() {
        // 4 秒单声道、8 kHz、16 位静音 WAV。只使用本机测试服务。
        let mut wav = b"RIFF\x24\xfa\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x40\x1f\x00\x00\x80\x3e\x00\x00\x02\x00\x10\x00data\x00\xfa\x00\x00".to_vec();
        wav.resize(64044, 0);
        wav[64043] = 12;
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/test.wav", server.local_addr().unwrap());
        let input = wav.clone();
        let worker = std::thread::spawn(move || {
            for turn in 0..2 {
                let (mut socket, _) = server.accept().unwrap();
                let headers = BufReader::new(&socket)
                    .lines()
                    .map_while(Result::ok)
                    .take_while(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join("\n")
                    .to_lowercase();
                let mut off = 0;
                if turn == 0 {
                    write!(socket, "HTTP/1.1 200 OK\r\n").unwrap();
                } else {
                    assert!(headers.contains("if-range: \"fixture\""));
                    off = headers
                        .split("range: bytes=")
                        .nth(1)
                        .unwrap()
                        .split('-')
                        .next()
                        .unwrap()
                        .parse()
                        .unwrap();
                    write!(socket,"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {off}-64043/64044\r\n").unwrap();
                }
                write!(
                    socket,
                    "Connection: close\r\nETag: \"fixture\"\r\nContent-Length: {}\r\n\r\n",
                    input.len() - off
                )
                .unwrap();
                socket.write_all(&input[off..]).unwrap();
            }
        });
        let head = Head::load(&url, "fixture", 4000, || true).unwrap();
        assert!((48000..64044).contains(&head.bytes.len()));
        let (mut joined, tail) = head.resume(&url, "fixture").unwrap();
        tail.into_reader().read_to_end(&mut joined).unwrap();
        assert_eq!(joined, wav);
        worker.join().unwrap();
    }
}
