use std::path::Path;

/// Error while reading a WAV file.
#[derive(Debug, thiserror::Error)]
#[error("cannot read WAV file: {0}")]
pub struct WavError(#[from] hound::Error);

/// Loads a WAV file as mono `f32` samples in `[-1, 1]`, plus its sample rate.
///
/// Multi-channel audio is averaged to mono. Integer samples are scaled by
/// `2^(bits-1)`; float samples pass through unchanged.
pub fn load_wav(path: &Path) -> Result<(Vec<f32>, u32), WavError> {
    let mut reader = hound::WavReader::open(path)?;
    let spec = reader.spec();
    let interleaved: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => reader.samples::<f32>().collect::<Result<_, _>>()?,
        hound::SampleFormat::Int => {
            let scale = (1u64 << (spec.bits_per_sample - 1)) as f32;
            reader
                .samples::<i32>()
                .map(|s| s.map(|v| v as f32 / scale))
                .collect::<Result<_, _>>()?
        }
    };
    let channels = usize::from(spec.channels.max(1));
    let mono = interleaved
        .chunks_exact(channels)
        .map(|frame| frame.iter().sum::<f32>() / channels as f32)
        .collect();
    Ok((mono, spec.sample_rate))
}

#[cfg(test)]
mod tests {
    use super::*;
    use hound::{SampleFormat, WavSpec, WavWriter};

    fn spec(channels: u16, rate: u32, bits: u16, format: SampleFormat) -> WavSpec {
        WavSpec {
            channels,
            sample_rate: rate,
            bits_per_sample: bits,
            sample_format: format,
        }
    }

    #[test]
    fn wav_i16_mono_roundtrip() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let mut w = WavWriter::create(file.path(), spec(1, 12_000, 16, SampleFormat::Int)).unwrap();
        w.write_sample(16384i16).unwrap();
        w.write_sample(-32768i16).unwrap();
        w.finalize().unwrap();
        assert_eq!(load_wav(file.path()).unwrap(), (vec![0.5, -1.0], 12_000));
    }

    #[test]
    fn wav_stereo_mixes_to_mono() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let mut w = WavWriter::create(file.path(), spec(2, 48_000, 16, SampleFormat::Int)).unwrap();
        w.write_sample(16384i16).unwrap();
        w.write_sample(0i16).unwrap();
        w.finalize().unwrap();
        assert_eq!(load_wav(file.path()).unwrap(), (vec![0.25], 48_000));
    }

    #[test]
    fn wav_float32_passthrough() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let mut w =
            WavWriter::create(file.path(), spec(1, 12_000, 32, SampleFormat::Float)).unwrap();
        w.write_sample(0.1f32).unwrap();
        w.finalize().unwrap();
        assert_eq!(load_wav(file.path()).unwrap(), (vec![0.1], 12_000));
    }

    #[test]
    fn wav_24bit_int() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let mut w = WavWriter::create(file.path(), spec(1, 12_000, 24, SampleFormat::Int)).unwrap();
        w.write_sample(4_194_304i32).unwrap();
        w.finalize().unwrap();
        assert_eq!(load_wav(file.path()).unwrap(), (vec![0.5], 12_000));
    }

    #[test]
    fn wav_missing_file_errors() {
        assert!(load_wav(Path::new("/nonexistent/openft.wav")).is_err());
    }
}
