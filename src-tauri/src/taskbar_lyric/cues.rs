use crate::models::LyricLine;
use serde_json::Value;

#[derive(Default)]
pub(super) struct Sample<'a> {
    pub title: &'a str,
    pub artist: &'a str,
    pub album: &'a str,
    pub cover: &'a str,
    pub line: &'a str,
    pub fill: Option<u16>,
}

#[derive(Default)]
pub(super) struct Cues {
    song: String,
    artist: String,
    album: String,
    cover: String,
    paused: Option<(u64, u64)>,
    shift: i64,
    lines: Vec<LyricLine>,
}

impl Cues {
    // Desktop lyrics already supplies a sparse update. Missing lines mean
    // "unchanged", whereas null explicitly discards the previous song.
    pub fn update(&mut self, patch: &Value) {
        if let Some(n) = patch["lyricOffsetMs"].as_i64() {
            self.shift = n;
        }
        if let Some(s) = patch["title"].as_str() {
            s.clone_into(&mut self.song);
        }
        if let Some(s) = patch["artist"].as_str() {
            s.clone_into(&mut self.artist);
        }
        if let Some(s) = patch["album"].as_str() {
            s.clone_into(&mut self.album);
        }
        if let Some(s) = patch["cover"].as_str() {
            s.clone_into(&mut self.cover);
        }
        if let Some(playing) = patch["playing"].as_bool() {
            let ms = |key: &str| patch[key].as_f64().unwrap_or(0.) as u64;
            self.paused = (!playing && !self.song.is_empty()).then(|| (ms("pos"), ms("dur")));
        }
        if patch["synced"] == false {
            self.lines.clear();
        } else if let Some(lines) = patch.get("lines") {
            self.lines = Vec::<LyricLine>::deserialize(lines).unwrap_or_default();
            self.lines.retain(|line| line.time_ms.is_some());
            self.lines.sort_by_key(|line| line.time_ms);
        }
    }

    // Cold restore populates the UI before a decoder exists. Once the engine
    // has a track, its metadata and clock always take priority.
    pub fn sample<'a>(
        &'a self,
        track: Option<&'a crate::engine::TrackInfo>,
        pos: u64,
        duration: u64,
    ) -> Sample<'a> {
        let (title, artist, album, cover, pos, duration) = if let Some(t) = track {
            (&t.title, &t.artist, &t.album, &t.cover, pos, duration)
        } else if let Some((saved, dur)) = self.paused {
            (
                &self.song,
                &self.artist,
                &self.album,
                &self.cover,
                saved,
                dur,
            )
        } else {
            return Sample::default();
        };
        let (line, fill) = self.at(title, artist, pos, duration);
        Sample {
            title,
            artist,
            album,
            cover,
            line,
            fill,
        }
    }

    pub fn fill_at(&self, song: &str, artist: &str, clock: u64, duration: u64) -> Option<u16> {
        self.at(song, artist, clock, duration).1
    }

    fn at(&self, song: &str, artist: &str, clock: u64, duration: u64) -> (&str, Option<u16>) {
        if self.song != song || self.artist != artist {
            return ("", None);
        }
        let Some(time) = clock.checked_add_signed(self.shift) else {
            return ("", None);
        };
        let after = self
            .lines
            .partition_point(|line| line.time_ms <= Some(time));
        if after == 0 {
            return ("", None);
        }
        let line = &self.lines[after - 1];
        if line.text.trim().is_empty() {
            return ("", None);
        }
        let start = line.time_ms.unwrap_or(0);
        let end = self
            .lines
            .get(after)
            .and_then(|l| l.time_ms)
            .unwrap_or(duration.saturating_add_signed(self.shift));
        let end = if end > start {
            end
        } else {
            start.saturating_add(6000)
        };
        let fraction = |a: u64, b: u64| {
            (time.saturating_sub(a) as f64 / b.saturating_sub(a).max(1) as f64).min(1.)
        };
        let mut sum = 0.;
        let mut length = 0.;
        for w in line.words.as_deref().unwrap_or_default() {
            let units: f64 = w
                .text
                .chars()
                .map(|c| if c.is_ascii() { 0.55 } else { 1. })
                .sum();
            sum += units * fraction(w.start_ms, w.end_ms);
            length += units;
        }
        let amount = if length > 0. {
            sum / length
        } else {
            fraction(start, end)
        };
        (line.text.trim(), Some((amount * 1000.).round() as u16))
    }
}

use serde::Deserialize;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn paused_restore_supplies_metadata_and_clock_until_playback() {
        let mut c = Cues::default();
        c.update(
            &json!({"title":"A", "artist":"B", "album":"C", "cover":"art.jpg",
            "playing":false, "pos":2500.5, "dur":3000,
            "lines":[{"timeMs":2000,"text":"line"}]}),
        );
        c.update(&json!({"lyricOffsetMs":0}));
        let s = c.sample(None, 0, 0);
        assert_eq!(
            (s.title, s.artist, s.album, s.cover),
            ("A", "B", "C", "art.jpg")
        );
        assert_eq!((s.line, s.fill), ("line", Some(500)));
        c.update(&json!({"playing":true}));
        assert_eq!(c.sample(None, 0, 0).title, "");
        c.update(&json!({"playing":false, "title":""}));
        assert_eq!(c.sample(None, 0, 0).line, "");
    }

    #[test]
    fn sparse_updates_preserve_words_and_signed_time() {
        let mut c = Cues::default();
        c.update(&json!({"title":"A","synced":true,"lines":[
            {"timeMs":2000,"text":"end"}, {"timeMs":null,"text":"unused"},
            {"timeMs":0,"text":"ab","words":[{"startMs":0,"endMs":400,"text":"a"},{"startMs":800,"endMs":1000,"text":"b"}]}
        ]}));
        c.update(&json!({"lyricOffsetMs":-200}));
        assert_eq!(c.at("A", "", 100, 3000), ("", None));
        assert_eq!(c.at("A", "", 800, 3000), ("ab", Some(500)));
        assert_eq!(c.at("A", "", 2600, 3000), ("end", Some(500)));
        assert_eq!(c.at("B", "", 800, 3000), ("", None));
        c.update(&json!({"lines":null}));
        assert_eq!(c.at("A", "", 800, 3000), ("", None));
    }
}
