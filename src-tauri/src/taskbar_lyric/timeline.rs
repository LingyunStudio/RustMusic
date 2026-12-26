use crate::models::LyricLine;

#[derive(Default)]
pub(super) struct Timeline {
    pub lines: Vec<LyricLine>,
    pub offset: i64,
}

impl Timeline {
    // 偏移只作用于播放时钟，行和字共用同一时间基准。
    pub fn current(&self, pos: u64, duration: u64) -> Option<(&str, u16)> {
        let pos = pos.saturating_add_signed(self.offset);
        let next = self.lines.partition_point(|l| l.time_ms <= Some(pos));
        let line = self.lines.get(next.checked_sub(1)?)?;
        let text = line.text.trim();
        if text.is_empty() {
            return None;
        }
        let start = line.time_ms?;
        let span_ms = self.lines.get(next).and_then(|l| l.time_ms)
            .unwrap_or_else(|| duration.saturating_add_signed(self.offset))
            .checked_sub(start).filter(|&span| span > 0).unwrap_or(8000);
        let mut sung = 0.0;
        let mut total = 0.0;
        for word in line.words.iter().flatten() {
            let weight: f64 = word.text.chars().map(|c| if c.is_ascii() { 1.0 } else { 2.0 }).sum();
            let span = word.end_ms.saturating_sub(word.start_ms).max(1);
            sung += weight * (pos.saturating_sub(word.start_ms) as f64 / span as f64).min(1.0);
            total += weight;
        }
        let ratio = if total > 0.0 {
            sung / total
        } else {
            (pos - start) as f64 / span_ms as f64
        };
        Some((text, (ratio.min(1.0) * 1000.0).round() as u16))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Word;

    fn line(ms: u64) -> LyricLine {
        LyricLine { time_ms: Some(ms), text: " 你好 ".into(), words: None, trans: None }
    }

    #[test]
    fn repeated_lines_seek_and_offset() {
        let t = Timeline { lines: vec![line(500), line(1500)], offset: 250 };
        assert_eq!(t.current(0, 2250), None);
        assert_eq!(t.current(750, 2250), Some(("你好", 500)));
        assert_eq!(t.current(1250, 2250), Some(("你好", 0)));
        assert_eq!(t.current(2000, 2250), Some(("你好", 750)));
        assert_eq!(t.current(250, 2250), Some(("你好", 0)));
    }

    #[test]
    fn words_hold_between_syllables() {
        let mut l = line(0);
        l.words = Some(vec![
            Word { start_ms: 0, end_ms: 400, text: "你".into() },
            Word { start_ms: 900, end_ms: 1100, text: "好".into() },
        ]);
        let t = Timeline { lines: vec![l], offset: -100 };
        assert_eq!(t.current(300, 0), Some(("你好", 250)));
        assert_eq!(t.current(900, 0), Some(("你好", 500)));
        assert_eq!(t.current(1200, 0), Some(("你好", 1000)));
    }
}
