//! The loudness of a stretch of 16-bit PCM: the root of the mean of the squares, cut to a whole number. It is the
//! same figure the server relay gates on, so the live rules call a stretch speech under the same threshold.

/// Above this a stretch counts as speech. It is set low, just above room noise.
pub(crate) const SPEECH_RMS: u32 = 300;

pub(crate) fn rms(samples: &[i16]) -> u32 {
    if samples.is_empty() {
        return 0;
    }
    let sum: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    (sum / samples.len() as f64).sqrt() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_is_silent() {
        assert_eq!(rms(&[]), 0);
        assert_eq!(rms(&[0; 160]), 0);
    }

    #[test]
    fn a_constant_level_is_its_own_rms_whatever_the_sign() {
        assert_eq!(rms(&[3000; 1600]), 3000);
        assert_eq!(rms(&[-3000; 1600]), 3000);
        assert_eq!(rms(&[50; 1600]), 50);
    }

    #[test]
    fn the_mean_is_of_the_squares_and_the_result_is_cut_not_rounded() {
        // (100^2 + 0) / 2 = 5000, root 70.71: cut to 70.
        assert_eq!(rms(&[100, 0]), 70);
        // A square wave between +400 and -400 is 400.
        assert_eq!(rms(&[400, -400, 400, -400]), 400);
    }

    #[test]
    fn the_extremes_do_not_overflow() {
        assert_eq!(rms(&[i16::MIN; 4]), 32768);
        assert_eq!(rms(&[i16::MAX; 4]), 32767);
    }

    #[test]
    fn the_speech_threshold_is_strictly_above_300() {
        assert!(rms(&[300; 100]) <= SPEECH_RMS);
        assert!(rms(&[301; 100]) > SPEECH_RMS);
    }
}
