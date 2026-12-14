//! Pure PCM helpers for the Windows loopback leg (MEE-177 slice 4): whole-frame
//! slicing, decode, downmix, streaming resample, i16 conversion and the trace
//! stats. No WASAPI, no Tauri, no threads — so the tests run on the Mac too.
//!
//! The output contract is the one the macOS sidecar already honours and the
//! webview assumes: 24 kHz mono i16 little-endian, an even byte count per
//! chunk (`packages/core/src/audio/system-player-worklet.ts` does
//! `new Int16Array(e.data)`, which throws on an odd length and loses the chunk).

use std::collections::VecDeque;

/// The rate the `system-player` worklet plays at (`SRC_RATE = 24000`).
pub(crate) const TARGET_RATE: u32 = 24_000;

/// JS boosts the system leg by `SYSTEM_AUDIO_GAIN = 24`
/// (`packages/core/src/hooks/useRelayConnection.ts`), tuned for the macOS tap,
/// which peaks around 0.01. WASAPI loopback is the mix at near full scale, so
/// the Windows leg is pre-attenuated by exactly the inverse: the level reaching
/// the relay roughly matches macOS and JS stays untouched. `rawPeak`/`rawRms`
/// in the stats are measured BEFORE this, so it can be tuned from real numbers.
pub(crate) const LOOPBACK_SCALE: f32 = 1.0 / 24.0;

/// Drain only whole frames. WASAPI hands out whole frames, but a partial one
/// left behind (never expected, cheap to rule out) would shift every later
/// sample by a byte and turn the stream into noise — so it stays for next time.
pub(crate) fn take_whole_frames(buf: &mut VecDeque<u8>, frame_bytes: usize) -> Vec<u8> {
    let whole = buf.len() - buf.len() % frame_bytes;
    buf.drain(..whole).collect()
}

/// Interleaved samples → f32 in [-1, 1]. Only the three shapes `open()` lets
/// through: 32-bit float, 16-bit int, 32-bit int (which also carries 24-bit
/// audio left-justified). The caller has validated the format.
pub(crate) fn decode_to_f32(bytes: &[u8], bits: u16, float: bool) -> Vec<f32> {
    match (bits, float) {
        (32, true) => bytes
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
            .collect(),
        (16, false) => bytes
            .chunks_exact(2)
            .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)
            .collect(),
        _ => bytes
            .chunks_exact(4)
            .map(|b| i32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f32 / i32::MAX as f32)
            .collect(),
    }
}

/// Average the channels. The relay leg is mono; averaging (not summing) keeps
/// a centred source at its own level.
pub(crate) fn downmix_to_mono(interleaved: &[f32], channels: usize) -> Vec<f32> {
    if channels == 1 {
        return interleaved.to_vec();
    }
    interleaved
        .chunks_exact(channels)
        .map(|frame| frame.iter().sum::<f32>() / channels as f32)
        .collect()
}

/// Streaming linear interpolation. Only for the fallback path (the endpoint
/// refused AUTOCONVERTPCM); speech for STT does not need better. The position
/// is kept as an exact integer in 1/dst-sample units and the last input sample
/// is carried over, so a chunk boundary is invisible: pushing a buffer in two
/// halves gives the same output as pushing it whole.
pub(crate) struct LinearResampler {
    src_rate: i64,
    dst_rate: i64,
    /// Next output position in input samples × dst_rate, relative to the start
    /// of the next push. Negative (down to -dst_rate) means between `prev` and
    /// the first sample of that push.
    pos: i64,
    /// Last sample of the previous push (input index -1).
    prev: f32,
}

impl LinearResampler {
    pub(crate) fn new(src_rate: u32, dst_rate: u32) -> Self {
        LinearResampler { src_rate: src_rate as i64, dst_rate: dst_rate as i64, pos: 0, prev: 0.0 }
    }

    pub(crate) fn push(&mut self, input: &[f32]) -> Vec<f32> {
        if self.src_rate == self.dst_rate {
            return input.to_vec();
        }
        let n = input.len() as i64;
        let at = |i: i64| if i < 0 { self.prev } else { input[i as usize] };
        let mut out = Vec::with_capacity((input.len() as i64 * self.dst_rate / self.src_rate + 1) as usize);
        // Interpolating needs index i+1, so stop once it would be past the end;
        // the rest is produced on the next push with this push's last sample as `prev`.
        while self.pos.div_euclid(self.dst_rate) + 1 < n {
            let i = self.pos.div_euclid(self.dst_rate);
            let frac = self.pos.rem_euclid(self.dst_rate) as f32 / self.dst_rate as f32;
            let (a, b) = (at(i), at(i + 1));
            out.push(a + (b - a) * frac);
            self.pos += self.src_rate;
        }
        if let Some(&last) = input.last() {
            self.prev = last;
            self.pos -= n * self.dst_rate;
        }
        out
    }
}

/// Scale, clamp to [-1, 1], and truncate to i16 at 32767 full scale — so the
/// most negative value is -32767, never -32768.
pub(crate) fn scale_to_i16(mono: &[f32], scale: f32) -> Vec<i16> {
    mono.iter().map(|&s| ((s * scale).clamp(-1.0, 1.0) * 32767.0) as i16).collect()
}

/// Exactly `2 * n` bytes, little-endian: the worklet's `Int16Array` view needs
/// an even length and the host byte order, which is LE on every Windows target.
pub(crate) fn i16_to_le_bytes(samples: &[i16]) -> Vec<u8> {
    samples.iter().flat_map(|s| s.to_le_bytes()).collect()
}

/// Counters for the `stats` trace line, reset on every `take()`. Emitted even
/// when all zeros: a dead capture must be distinguishable from a quiet meeting.
#[derive(Default)]
pub(crate) struct Stats {
    pub(crate) packets: u64,
    pub(crate) silent_packets: u64,
    pub(crate) discontinuities: u64,
    pub(crate) empty_polls: u64,
    pub(crate) frames_sent: u64,
    pub(crate) chunks_dropped: u64,
    raw_peak: f32,
    raw_sum_sq: f64,
    raw_count: u64,
    out_peak: u16,
}

impl Stats {
    /// The mono 24 kHz signal BEFORE `LOOPBACK_SCALE` — what Windows gave us.
    pub(crate) fn observe_raw(&mut self, mono: &[f32]) {
        for &s in mono {
            self.raw_peak = self.raw_peak.max(s.abs());
            self.raw_sum_sq += (s as f64) * (s as f64);
        }
        self.raw_count += mono.len() as u64;
    }

    /// Samples that actually went to the webview.
    pub(crate) fn observe_out(&mut self, samples: &[i16]) {
        for &s in samples {
            self.out_peak = self.out_peak.max(s.unsigned_abs());
        }
        self.frames_sent += samples.len() as u64;
    }

    /// The `stats` event object; everything is reset for the next window.
    pub(crate) fn take(&mut self) -> serde_json::Value {
        let s = std::mem::take(self);
        let round = |x: f64| (x * 1e5).round() / 1e5;
        let rms = if s.raw_count == 0 { 0.0 } else { (s.raw_sum_sq / s.raw_count as f64).sqrt() };
        serde_json::json!({
            "event": "stats",
            "packets": s.packets,
            "silentPackets": s.silent_packets,
            "discontinuities": s.discontinuities,
            "emptyPolls": s.empty_polls,
            "framesSent": s.frames_sent,
            "chunksDropped": s.chunks_dropped,
            "rawPeak": round(s.raw_peak as f64),
            "rawRms": round(rms),
            "outPeak": round(s.out_peak as f64 / 32767.0),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn take_whole_frames_leaves_a_partial_frame() {
        let mut buf: VecDeque<u8> = (0u8..7).collect();
        assert_eq!(take_whole_frames(&mut buf, 4), vec![0, 1, 2, 3]);
        assert_eq!(buf.len(), 3);
    }

    #[test]
    fn take_whole_frames_takes_an_exact_multiple() {
        let mut buf: VecDeque<u8> = (0u8..8).collect();
        assert_eq!(take_whole_frames(&mut buf, 4).len(), 8);
        assert!(buf.is_empty());
    }

    #[test]
    fn decode_known_values() {
        let f: Vec<u8> = [0.5f32, -1.0].iter().flat_map(|x| x.to_le_bytes()).collect();
        assert_eq!(decode_to_f32(&f, 32, true), vec![0.5, -1.0]);
        let i16s: Vec<u8> = [16384i16, -32768].iter().flat_map(|x| x.to_le_bytes()).collect();
        assert_eq!(decode_to_f32(&i16s, 16, false), vec![0.5, -1.0]);
        let i32s: Vec<u8> = [i32::MAX, 0].iter().flat_map(|x| x.to_le_bytes()).collect();
        assert_eq!(decode_to_f32(&i32s, 32, false), vec![1.0, 0.0]);
    }

    #[test]
    fn downmix_averages_stereo() {
        assert_eq!(downmix_to_mono(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
        assert_eq!(downmix_to_mono(&[0.25, -0.25], 1), vec![0.25, -0.25]);
    }

    #[test]
    fn resampler_halves_48k_and_passes_24k_through() {
        let input: Vec<f32> = (0..480).map(|i| (i as f32 * 0.01).sin()).collect();
        let out = LinearResampler::new(48_000, TARGET_RATE).push(&input);
        assert!((out.len() as i64 - 240).abs() <= 1, "got {}", out.len());
        assert_eq!(LinearResampler::new(TARGET_RATE, TARGET_RATE).push(&input), input);
    }

    #[test]
    fn resampler_is_continuous_across_pushes() {
        // 44.1 kHz → 24 kHz: a fractional step, so the carried position matters.
        let input: Vec<f32> = (0..1000).map(|i| (i as f32 * 0.037).sin()).collect();
        let whole = LinearResampler::new(44_100, TARGET_RATE).push(&input);
        let mut r = LinearResampler::new(44_100, TARGET_RATE);
        // Split at 436: the next output then falls between input[435] and
        // input[436], so it can only be right if the carried `prev` is used.
        let mut halves = r.push(&input[..436]);
        halves.extend(r.push(&input[436..]));
        assert_eq!(halves, whole);
    }

    #[test]
    fn resampler_interpolates_a_ramp_exactly() {
        // Linear interpolation of a ramp is exact: output k sits at input
        // position k * 44100/24000, so its value is that position. Pins the
        // interpolation itself (a nearest-left or endpoint-swapped version
        // still passes the length and continuity tests).
        let input: Vec<f32> = (0..1000).map(|i| i as f32).collect();
        let mut r = LinearResampler::new(44_100, TARGET_RATE);
        let mut out = r.push(&input[..436]);
        out.extend(r.push(&input[436..]));
        assert!(out.len() > 500);
        for (k, v) in out.iter().enumerate() {
            let want = k as f64 * 44_100.0 / 24_000.0;
            assert!((*v as f64 - want).abs() <= 1e-3, "out[{k}] = {v}, want {want}");
        }
    }

    #[test]
    fn scale_to_i16_applies_scale_and_clamps() {
        // 32767 / 24 = 1365.29…, truncated.
        assert_eq!(scale_to_i16(&[1.0], LOOPBACK_SCALE), vec![1365]);
        assert_eq!(scale_to_i16(&[2.0, -2.0], 1.0), vec![32767, -32767]);
    }

    #[test]
    fn i16_to_le_bytes_is_even_and_little_endian() {
        for n in 0..5 {
            assert_eq!(i16_to_le_bytes(&vec![0i16; n]).len(), 2 * n);
        }
        assert_eq!(i16_to_le_bytes(&[0x0102, -1]), vec![0x02, 0x01, 0xff, 0xff]);
    }

    #[test]
    fn stats_take_reports_and_resets() {
        let mut s = Stats::default();
        s.observe_raw(&[0.5, -1.0, 0.5, -1.0]);
        s.observe_out(&[100, -32767]);
        s.packets = 3;
        let v = s.take();
        for key in [
            "packets", "silentPackets", "discontinuities", "emptyPolls", "framesSent",
            "chunksDropped", "rawPeak", "rawRms", "outPeak",
        ] {
            assert!(v.get(key).is_some(), "missing {key}");
        }
        assert_eq!(v["event"], "stats");
        assert_eq!(v["packets"], 3);
        assert_eq!(v["framesSent"], 2);
        assert_eq!(v["rawPeak"], 1.0);
        // sqrt((0.25 + 1 + 0.25 + 1) / 4) = sqrt(0.625)
        assert_eq!(v["rawRms"], 0.79057);
        assert_eq!(v["outPeak"], 1.0);

        let again = s.take();
        for key in [
            "packets", "silentPackets", "discontinuities", "emptyPolls", "framesSent", "chunksDropped",
        ] {
            assert_eq!(again[key], 0, "{key}");
        }
        for key in ["rawPeak", "rawRms", "outPeak"] {
            assert_eq!(again[key], 0.0, "{key}");
        }
    }
}
