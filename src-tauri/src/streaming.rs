//! 边下边播的核心原语：下载线程顺序写 `.part` 缓存文件，播放端拿到一个
//! "会生长的文件"读取器（`StreamingFile`）——读取位置越过已下载边界时
//! 阻塞等待数据到达，下载完成后按真实 EOF 收场，失败时以 EOF 结束播放。
//!
//! 这样 symphonia/rodio 的解码器看到的仍是一个 Read + Seek 的普通文件，
//! 无需感知网络；seek 只改文件位置，是否需要等待数据由 read 的阻塞逻辑
//! 统一处理（读到未下载区域就等，直到数据到位或下载终止）。

use std::fs;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

#[derive(Debug, Clone, Copy)]
struct State {
    /// 已落盘字节数（下载线程每写入一块后推进）
    ready: u64,
    prefix_ready: bool,
    /// HTTP content-length；0 = 未知（未知长度不做流式开播，回退整段下载）
    total: u64,
    /// 下载成功结束（此时 ready == 实际文件大小）
    done: bool,
    /// 下载失败（读取端视为 EOF，播放自然结束）
    failed: bool,
    /// 读取器代次：每次 `cancel_readers()` 递增，仅终止旧代次的阻塞读取器，
    /// 允许用户切回仍在缓存中的同一首歌时重新打开新代次的流式读取器
    reader_gen: u64,
}

/// 下载进度与终止状态的共享端。下载线程持有它推进进度；
/// 每个播放端读取器（`StreamingFile`）引用它做阻塞等待。
pub struct StreamingDownload {
    state: Mutex<State>,
    cv: Condvar,
    /// `.part` 下载中间文件
    pub part: PathBuf,
    /// 下载完成后的最终缓存文件名
    pub dest: PathBuf,
    /// 文件头嗅探结果：是否 MP4 容器（预缓冲达标后由 engine 写入一次）
    mp4: Mutex<bool>,
    after_rename: Mutex<Option<Box<dyn FnOnce(PathBuf) + Send>>>,
}

impl StreamingDownload {
    pub fn new(part: PathBuf, dest: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(State {
                ready: 0,
                prefix_ready: false,
                total: 0,
                done: false,
                failed: false,
                reader_gen: 0,
            }),
            cv: Condvar::new(),
            part,
            dest,
            mp4: Mutex::new(false),
            after_rename: Mutex::new(None),
        })
    }

    /// 延迟改名成功后更新缓存索引。
    pub fn on_rename(&self, f: impl FnOnce(PathBuf) + Send + 'static) {
        *self.after_rename.lock().unwrap() = Some(Box::new(f));
    }

    pub fn reader_generation(&self) -> u64 {
        self.state.lock().unwrap().reader_gen
    }

    pub fn set_total(&self, total: u64) {
        if total > 0 {
            let mut st = self.state.lock().unwrap();
            st.total = total;
            self.cv.notify_all();
        }
    }

    /// 已校验的歌曲开头已全部写入，即使低码率文件小于常规字节阈值也可以开始解码。
    pub fn publish_prefix(&self, ready: u64) {
        let mut st = self.state.lock().unwrap();
        st.ready = st.ready.max(ready);
        st.prefix_ready = ready > 0;
        self.cv.notify_all();
    }

    /// 下载线程每写入一块后调用：推进已就绪字节数并唤醒所有等待中的读取器
    pub fn publish(&self, ready: u64) {
        let mut st = self.state.lock().unwrap();
        if ready > st.ready {
            st.ready = ready;
            self.cv.notify_all();
        }
    }

    /// 下载结束：ok = 成功（之后按真实 EOF 收场），否则失败（读取端立即 EOF）
    pub fn finish(&self, ok: bool, final_size: u64) {
        let mut st = self.state.lock().unwrap();
        st.done = true;
        st.failed = !ok;
        if ok && final_size > st.ready {
            st.ready = final_size;
        }
        self.cv.notify_all();
    }

    /// 预缓冲嗅探结果（engine 在预缓冲达标后写一次）
    pub fn set_mp4(&self, v: bool) {
        *self.mp4.lock().unwrap() = v;
    }

    pub fn is_mp4(&self) -> bool {
        *self.mp4.lock().unwrap()
    }

    /// 当前快照（ready, total, done, failed）
    pub fn snapshot(&self) -> (u64, u64, bool, bool) {
        let st = self.state.lock().unwrap();
        (st.ready, st.total, st.done, st.failed)
    }

    /// 等待预缓冲达标 / 下载结束 / 失败，三者任一发生即返回。
    /// 返回 (已就绪字节, 是否已结束, 是否失败)。
    pub fn wait_prebuffer(&self, target: u64) -> (u64, bool, bool) {
        let mut st = self.state.lock().unwrap();
        loop {
            if st.failed || st.done || st.prefix_ready || (st.total > 0 && st.ready >= target.min(st.total)) {
                return (st.ready, st.done, st.failed);
            }
            let (guard, _) = self
                .cv
                .wait_timeout(st, Duration::from_millis(300))
                .unwrap();
            st = guard;
        }
    }

    /// 取消播放端等待：切歌或停播时立即唤醒阻塞在 `wait_for` 的旧音频/解码线程，
    /// 让旧流以 EOF 退出（后台下载本身继续完成并落盘缓存；后续重新打开的新读取器不受影响）
    pub fn cancel_readers(&self) {
        let mut st = self.state.lock().unwrap();
        st.reader_gen = st.reader_gen.wrapping_add(1);
        self.cv.notify_all();
    }

    /// 阻塞直到 `pos` 位置的数据可用（或下载终止）。供 `StreamingFile::read` 使用。
    fn wait_for(&self, pos: u64, gen: u64) -> io::Result<Frontier> {
        let mut st = self.state.lock().unwrap();
        loop {
            if st.reader_gen != gen {
                return Ok(Frontier {
                    len: st.ready,
                    eof: true,
                });
            }
            if st.failed {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "download failed",
                ));
            }
            if st.done {
                // 始终以实际已落盘字节 st.ready 为终点，防止服务端提前断开导致 ready < total 时死循环
                let len = st.ready;
                return Ok(Frontier {
                    len,
                    eof: pos >= len,
                });
            }
            if pos < st.ready {
                return Ok(Frontier {
                    len: st.ready,
                    eof: false,
                });
            }
            let (guard, _) = self
                .cv
                .wait_timeout(st, Duration::from_millis(300))
                .unwrap();
            st = guard;
        }
    }
}

/// read 调用时数据前沿的状态
struct Frontier {
    /// 当前可读（或最终）长度
    len: u64,
    /// 位置已越过文件末尾（下载已完成）
    eof: bool,
}

/// 阻塞式"会生长的文件"读取器。实现 Read + Seek（供 rodio 解码器使用）
/// 与 symphonia 的 MediaSource（供 symdec 直连源使用）。
pub struct StreamingFile {
    shared: Arc<StreamingDownload>,
    file: Option<fs::File>,
    file_pos: u64,
    pos: u64,
    /// 打开时的读取器代次（cancel_readers 递增后本读取器立即按 EOF 退出）
    gen: u64,
    /// 是否向 symphonia 声明可寻址：
    /// fragmented MP4（B 站 DASH m4s）若声明可寻址，IsoMp4Reader::try_new 会顺序扫描
    /// 全文件全部顶层 atom 直到 100% EOF，导致边下边播退化成整段下完才起播；
    /// 声明为 false 时 IsoMp4Reader 读到 moov/sidx 即刻返回，按 moof+mdat 增量边下边播。
    seekable: bool,
}

impl StreamingFile {
    /// 打开读取器（默认可寻址，供 mp3/flac 或 tail-moov 回退使用）
    pub fn open(shared: Arc<StreamingDownload>) -> io::Result<Self> {
        Self::open_with_mode(shared, true)
    }

    /// 以非寻址增量流模式打开（供 B 站 DASH fMP4 / faststart m4a 真正边下边播使用）
    pub fn open_unseekable(shared: Arc<StreamingDownload>) -> io::Result<Self> {
        Self::open_with_mode(shared, false)
    }

    fn open_with_mode(shared: Arc<StreamingDownload>, seekable: bool) -> io::Result<Self> {
        let gen = shared.reader_generation();
        Self::open_generation(shared, seekable, gen)
    }

    pub(crate) fn open_generation(
        shared: Arc<StreamingDownload>,
        seekable: bool,
        gen: u64,
    ) -> io::Result<Self> {
        let (file, pos) = match fs::File::open(&shared.part) {
            Ok(f) => (f, 0),
            Err(_) if shared.dest.exists() => (fs::File::open(&shared.dest)?, 0),
            Err(e) => return Err(e),
        };
        Ok(Self {
            shared,
            file: Some(file),
            file_pos: 0,
            pos,
            gen,
            seekable,
        })
    }
}

impl Drop for StreamingFile {
    fn drop(&mut self) {
        // 先显式释放文件句柄，再尝试重命名或清理 .part（Windows 上持有句柄时 rename/remove 必失败）
        self.file.take();
        let (_, _, done, failed) = self.shared.snapshot();
        if done && self.shared.part.exists() {
            if failed || self.shared.dest.exists() {
                let _ = fs::remove_file(&self.shared.part);
            } else if fs::rename(&self.shared.part, &self.shared.dest).is_ok() {
                if let Some(callback) = self.shared.after_rename.lock().unwrap().take() {
                    let path = self.shared.dest.clone();
                    let _ = std::thread::Builder::new().spawn(move || callback(path));
                }
            }
        }
    }
}

impl Read for StreamingFile {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        loop {
            // 只读到数据前沿，绝不越过（前沿之外是未落盘的空洞）
            let f = self.shared.wait_for(self.pos, self.gen)?;
            if f.eof {
                return Ok(0);
            }
            let want = (f.len - self.pos).min(buf.len() as u64) as usize;
            if want == 0 {
                continue;
            }
            let file = self
                .file
                .as_mut()
                .ok_or_else(|| io::Error::new(io::ErrorKind::BrokenPipe, "file closed"))?;
            if self.file_pos != self.pos {
                file.seek(SeekFrom::Start(self.pos))?;
                self.file_pos = self.pos;
            }
            let n = file.read(&mut buf[..want])?;
            self.pos += n as u64;
            self.file_pos += n as u64;
            if n == 0 {
                // 物理文件已达 EOF：不再继续自旋，按 EOF 退出
                return Ok(0);
            }
            return Ok(n);
        }
    }
}

impl Seek for StreamingFile {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        let (ready, total, _done, _) = self.shared.snapshot();
        let base_end = if total > 0 { total } else { ready };
        let new_pos: i128 = match pos {
            SeekFrom::Start(n) => n as i128,
            SeekFrom::Current(d) => self.pos as i128 + d as i128,
            SeekFrom::End(d) => base_end as i128 + d as i128,
        };
        if new_pos < 0 || new_pos > u64::MAX as i128 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid seek to a negative or overflowing position",
            ));
        }
        self.pos = new_pos as u64;
        Ok(self.pos)
    }
}

impl symphonia::core::io::MediaSource for StreamingFile {
    /// B 站 DASH fMP4 / faststart MP4 必须报 `false`，否则 symphonia IsoMp4Reader::try_new
    /// 会扫描全文件所有顶层 atom 直至 100% EOF，阻塞直到整段下载完成。
    fn is_seekable(&self) -> bool {
        self.seekable && self.shared.snapshot().1 > 0
    }

    fn byte_len(&self) -> Option<u64> {
        let t = self.shared.snapshot().1;
        (t > 0).then_some(t)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancelled_stream_fallback_cannot_read_from_the_new_generation() {
        let dir = std::env::temp_dir().join(format!("rustmusic-stream-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let part = dir.join("a.1.part");
        let dest = dir.join("a");
        let other = dir.join("a.2.part");
        fs::write(&part, b"music").unwrap();
        fs::write(&other, b"other").unwrap();
        let stream = StreamingDownload::new(part, dest.clone());
        stream.publish(5);
        let old = stream.reader_generation();
        stream.cancel_readers();
        let mut fallback = StreamingFile::open_generation(stream.clone(), true, old).unwrap();
        let mut data = [0; 5];
        assert_eq!(fallback.read(&mut data).unwrap(), 0);
        let mut fresh = StreamingFile::open(stream.clone()).unwrap();
        fresh.read_exact(&mut data).unwrap();
        assert_eq!(&data, b"music");
        stream.finish(true, 5);
        drop(fresh);
        drop(fallback);
        assert_eq!(fs::read(&dest).unwrap(), b"music");
        assert_eq!(fs::read(&other).unwrap(), b"other");
        fs::remove_file(dest).unwrap();
        fs::remove_file(other).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    /// 状态机：预缓冲等待在达标/结束/失败三个出口都能返回
    #[test]
    fn verified_prefix_can_start_below_the_default_byte_threshold() {
        let shared = StreamingDownload::new("prefix.part".into(), "prefix.wav".into());
        shared.set_total(900_000);
        shared.publish_prefix(48_000);
        assert_eq!(shared.wait_prebuffer(128 * 1024), (48_000, false, false));
    }

    #[test]
    fn prebuffer_and_finish() {
        let sd = StreamingDownload::new(PathBuf::from("a.part"), PathBuf::from("a"));
        sd.set_total(1000);
        sd.publish(100);
        // 不阻塞测试：target 未达、未结束——wait_prebuffer 会阻塞，因此
        // 只验证非阻塞接口与终态语义
        assert_eq!(sd.snapshot(), (100, 1000, false, false));
        sd.publish(900);
        assert_eq!(sd.snapshot(), (900, 1000, false, false));
        sd.finish(true, 1000);
        let (ready, done, failed) = sd.wait_prebuffer(1000);
        assert!((ready, done, failed) == (1000, true, false));
    }

    /// 失败后读取端立即按 EOF 收场
    #[test]
    fn finish_failed_is_eof() {
        let sd = StreamingDownload::new(PathBuf::from("b.part"), PathBuf::from("b"));
        sd.set_total(500);
        sd.publish(100);
        sd.finish(false, 0);
        let (_, done, failed) = sd.wait_prebuffer(500);
        assert!(done && failed);
    }

    /// 边下边播端到端冒烟：把一个真实音频文件分块模拟下载（每块间隔 30ms，
    /// 远慢于解码消费速度），流式源必须能完整解码到最后。
    /// 运行：STREAMING_TEST_FILE=<音频路径> cargo test -- --ignored --nocapture
    #[test]
    #[ignore]
    fn streaming_decode_smoke() {
        use std::io::Write as _;
        let src_path = std::env::var("STREAMING_TEST_FILE").expect("set STREAMING_TEST_FILE");
        let data = std::fs::read(&src_path).expect("read source");
        let dir = std::env::temp_dir().join("rustmusic_streaming_test");
        std::fs::create_dir_all(&dir).unwrap();
        let part = dir.join("smoke.part");
        let dest = dir.join("smoke.bin");
        let dest_for_writer = dest.clone();
        let _ = std::fs::remove_file(&part);
        let _ = std::fs::remove_file(&dest);

        let shared = StreamingDownload::new(part.clone(), dest.clone());
        shared.set_total(data.len() as u64);

        // 模拟下载线程：64KB 一块，每块 30ms（32KB/s ≈ 远慢于实时解码）
        let writer = std::thread::spawn({
            let shared = Arc::clone(&shared);
            move || {
                let mut f = std::fs::File::create(&part).unwrap();
                for chunk in data.chunks(64 * 1024) {
                    f.write_all(chunk).unwrap();
                    shared.publish(f.metadata().unwrap().len());
                    std::thread::sleep(Duration::from_millis(30));
                }
                drop(f);
                shared.finish(true, data.len() as u64);
                std::fs::rename(&part, &dest_for_writer).ok();
            }
        });

        let t0 = std::time::Instant::now();
        // 等第一块数据落盘（对应 engine 的预缓冲门槛）再打开流式源
        while shared.snapshot().0 == 0 {
            std::thread::sleep(Duration::from_millis(5));
        }
        let mut src = crate::symdec::SymphoniaSource::open_streaming(Arc::clone(&shared), 0)
            .expect("open streaming");
        use rodio::Source as _;
        let total: u64 = src.by_ref().count() as u64;
        let elapsed = t0.elapsed();
        println!(
            "decoded {total} samples in {elapsed:?}; total_duration={:?}",
            src.total_duration()
        );
        assert!(total > 0, "no samples decoded");
        // 数据以约 2MB/s 供给且解码快于供给：断言解码经历了等待而非一次性读完
        assert!(
            elapsed.as_secs_f64() > 1.0,
            "解码未经历阻塞等待，疑似一次性读完"
        );
        writer.join().unwrap();
        let _ = std::fs::remove_file(&dest);
    }

    /// 实网验证 B 站真实 DASH m4s 边下边播：
    /// 模拟慢速下载（64KB / 60ms），验证 128KB 预缓冲达标后 `open_streaming` 与首批样本解码
    /// 必须在整段下完之前（done == false, ready < total/2）即刻完成，绝不阻塞等 100% 下载。
    #[test]
    #[ignore]
    fn live_bili_m4s_starts_before_download_completes() {
        use std::io::Write as _;

        let (bvid, cid) = crate::bilibili::parse_rid("BV1BZbSzZEGT").expect("parse bvid");
        let (audio_url, quality) =
            crate::bilibili::audio_stream(&bvid, cid, None).expect("fetch bili audio_url");
        let resp = crate::net::shared_agent()
            .get(&audio_url)
            .set("Referer", "https://www.bilibili.com/")
            .set(
                "User-Agent",
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            )
            .timeout(Duration::from_secs(30))
            .call()
            .expect("download bili m4s");
        let mut data = Vec::new();
        resp.into_reader()
            .take(4 * 1024 * 1024)
            .read_to_end(&mut data)
            .expect("read m4s bytes");
        assert!(data.len() > 512 * 1024, "m4s too small: {}", data.len());
        println!("fetched real Bilibili m4s ({quality}): {} bytes", data.len());

        let dir = std::env::temp_dir().join("rustmusic_bili_stream_test");
        std::fs::create_dir_all(&dir).unwrap();
        let part = dir.join("bili_test.part");
        let dest = dir.join("bili_test.m4s");
        let _ = std::fs::remove_file(&part);
        let _ = std::fs::remove_file(&dest);

        let shared = StreamingDownload::new(part.clone(), dest.clone());
        let total_len = data.len() as u64;
        shared.set_total(total_len);
        shared.set_mp4(true);

        let writer = std::thread::spawn({
            let shared = Arc::clone(&shared);
            let part = part.clone();
            let dest = dest.clone();
            move || {
                let mut f = std::fs::File::create(&part).unwrap();
                let mut written = 0u64;
                for chunk in data.chunks(64 * 1024) {
                    f.write_all(chunk).unwrap();
                    written += chunk.len() as u64;
                    shared.publish(written);
                    std::thread::sleep(Duration::from_millis(50));
                }
                drop(f);
                shared.finish(true, written);
                let _ = std::fs::rename(&part, &dest);
            }
        });

        let t0 = std::time::Instant::now();
        let (ready_pre, done_pre, failed_pre) = shared.wait_prebuffer(128 * 1024);
        assert!(!failed_pre);
        println!(
            "prebuffer reached in {:?}: ready={ready_pre}/{total_len}, done={done_pre}",
            t0.elapsed()
        );

        let mut src = crate::symdec::SymphoniaSource::open_streaming(Arc::clone(&shared), 0)
            .expect("open_streaming failed");
        let first_batch: usize = src.by_ref().take(16_384).count();
        let (ready_after_first, _, done_after_first, _) = shared.snapshot();
        println!(
            "✓ opened & decoded {first_batch} samples in {:?} while downloaded {ready_after_first}/{total_len} ({:.1}%), done={done_after_first}",
            t0.elapsed(),
            (ready_after_first as f64) * 100.0 / (total_len as f64),
        );
        assert_eq!(first_batch, 16_384);
        assert!(
            !done_after_first && ready_after_first < total_len / 2,
            "streaming blocked until full download! ready={ready_after_first}/{total_len}, done={done_after_first}"
        );

        // 验证切歌时 cancel_readers 立即终止旧读取器，且切回时可打开新读取器继续解码
        shared.cancel_readers();
        let remaining_old: usize = src.by_ref().count();
        drop(src);
        let mut src2 = crate::symdec::SymphoniaSource::open_streaming(Arc::clone(&shared), 0)
            .expect("reopen streaming after cancel_readers failed");
        let reopened_samples: usize = src2.by_ref().take(4096).count();
        assert_eq!(reopened_samples, 4096);
        println!("✓ cancel_readers stopped old reader cleanly (drained {remaining_old} buffered) and reopened cleanly");
        drop(src2);

        writer.join().unwrap();
        let _ = std::fs::remove_file(&part);
        let _ = std::fs::remove_file(&dest);
    }

    #[test]
    fn drop_cleans_part_when_dest_already_exists() {
        let dir = std::env::temp_dir().join(format!("rustmusic-stream-drop-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let part = dir.join("song.part");
        let dest = dir.join("song.mp3");
        std::fs::write(&part, b"part-bytes").unwrap();
        std::fs::write(&dest, b"dest-bytes").unwrap();
        let shared = StreamingDownload::new(part.clone(), dest.clone());
        shared.finish(true, 10);
        {
            let _reader = StreamingFile::open(Arc::clone(&shared)).unwrap();
        }
        assert!(!part.exists(), ".part should be removed when dest already exists");
        assert!(dest.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
