/* Minimal C interface between openft (Rust) and ft8_lib. */
#ifndef OPENFT_FT8LIB_SHIM_H
#define OPENFT_FT8LIB_SHIM_H

typedef struct
{
    float snr;
    float time_sec;
    float freq_hz;
    char text[36];
} openft_decode_t;

/* Clears the table of recently heard callsigns. */
void openft_ft8lib_reset(void);

/* Decodes one slot of mono audio. Returns the number of decodes written to
 * out (at most max_out), or a negative value on error. Not thread-safe: the
 * callsign table is global, callers must serialize. */
int openft_ft8lib_decode(int is_ft4, const float* samples, int num_samples, int sample_rate,
                         openft_decode_t* out, int max_out);

#endif
