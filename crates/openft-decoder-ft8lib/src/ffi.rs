//! Raw bindings to `csrc/shim.c`.

use std::os::raw::{c_char, c_float, c_int};

#[repr(C)]
#[derive(Clone, Copy)]
pub struct OpenftDecode {
    pub snr: c_float,
    pub time_sec: c_float,
    pub freq_hz: c_float,
    pub text: [c_char; 36],
}

impl Default for OpenftDecode {
    fn default() -> Self {
        Self {
            snr: 0.0,
            time_sec: 0.0,
            freq_hz: 0.0,
            text: [0; 36],
        }
    }
}

extern "C" {
    #[allow(dead_code)]
    pub fn openft_ft8lib_reset();
    pub fn openft_ft8lib_decode(
        is_ft4: c_int,
        samples: *const c_float,
        num_samples: c_int,
        sample_rate: c_int,
        out: *mut OpenftDecode,
        max_out: c_int,
    ) -> c_int;
    pub fn openft_ft8lib_encode(
        is_ft4: c_int,
        text: *const c_char,
        freq_hz: c_float,
        sample_rate: c_int,
        out: *mut c_float,
        max_samples: c_int,
    ) -> c_int;
}
