/* Adapted from ft8_lib demo/decode_ft8.c (MIT, Karlis Goba). */
#include "shim.h"

#include <common/monitor.h>
#include <ft8/constants.h>
#include <ft8/decode.h>
#include <ft8/encode.h>
#include <ft8/message.h>

#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

#ifdef _MSC_VER
char* stpcpy(char* dst, const char* src)
{
    size_t len = strlen(src);
    memcpy(dst, src, len + 1);
    return dst + len;
}
#endif

enum
{
    kMin_score = 10,
    kMax_candidates = 140,
    kLDPC_iterations = 25,
    kMax_decoded_messages = 50,
    kFreq_osr = 2,
    kTime_osr = 2,
    kCallsign_hashtable_size = 256,
    kCallsign_max_age = 10
};

/* ---- callsign hash table (shared by all decodes) ---- */

static struct
{
    char callsign[12]; /* up to 11 chars + NUL */
    uint32_t hash;     /* 8 MSBs: age; 22 LSBs: hash */
} callsign_hashtable[kCallsign_hashtable_size];

static void hashtable_cleanup(uint8_t max_age)
{
    for (int i = 0; i < kCallsign_hashtable_size; ++i)
    {
        if (callsign_hashtable[i].callsign[0] == '\0')
            continue;
        uint8_t age = (uint8_t)(callsign_hashtable[i].hash >> 24);
        if (age > max_age)
        {
            callsign_hashtable[i].callsign[0] = '\0';
            callsign_hashtable[i].hash = 0;
        }
        else
        {
            callsign_hashtable[i].hash = (((uint32_t)age + 1u) << 24) | (callsign_hashtable[i].hash & 0x3FFFFFu);
        }
    }
}

static void hashtable_add(const char* callsign, uint32_t hash)
{
    uint16_t hash10 = (hash >> 12) & 0x3FFu;
    int idx = (hash10 * 23) % kCallsign_hashtable_size;
    while (callsign_hashtable[idx].callsign[0] != '\0')
    {
        if (((callsign_hashtable[idx].hash & 0x3FFFFFu) == hash) && (0 == strcmp(callsign_hashtable[idx].callsign, callsign)))
        {
            callsign_hashtable[idx].hash &= 0x3FFFFFu; /* reset age */
            return;
        }
        idx = (idx + 1) % kCallsign_hashtable_size;
    }
    strncpy(callsign_hashtable[idx].callsign, callsign, 11);
    callsign_hashtable[idx].callsign[11] = '\0';
    callsign_hashtable[idx].hash = hash;
}

static bool hashtable_lookup(ftx_callsign_hash_type_t hash_type, uint32_t hash, char* callsign)
{
    uint8_t shift = (hash_type == FTX_CALLSIGN_HASH_10_BITS) ? 12 : (hash_type == FTX_CALLSIGN_HASH_12_BITS ? 10 : 0);
    uint16_t hash10 = (hash >> (12 - shift)) & 0x3FFu;
    int idx = (hash10 * 23) % kCallsign_hashtable_size;
    while (callsign_hashtable[idx].callsign[0] != '\0')
    {
        if (((callsign_hashtable[idx].hash & 0x3FFFFFu) >> shift) == hash)
        {
            strcpy(callsign, callsign_hashtable[idx].callsign);
            return true;
        }
        idx = (idx + 1) % kCallsign_hashtable_size;
    }
    callsign[0] = '\0';
    return false;
}

static ftx_callsign_hash_interface_t hash_if = {
    .lookup_hash = hashtable_lookup,
    .save_hash = hashtable_add
};

void openft_ft8lib_reset(void)
{
    memset(callsign_hashtable, 0, sizeof(callsign_hashtable));
}

/* ---- decoding ---- */

static int decode_waterfall(const monitor_t* mon, openft_decode_t* out, int max_out)
{
    const ftx_waterfall_t* wf = &mon->wf;
    ftx_candidate_t candidates[kMax_candidates];
    int num_candidates = ftx_find_candidates(wf, kMax_candidates, candidates, kMin_score);

    ftx_message_t decoded[kMax_decoded_messages];
    ftx_message_t* decoded_hashtable[kMax_decoded_messages] = { 0 };
    int num_out = 0;

    for (int i = 0; i < num_candidates && num_out < max_out && num_out < kMax_decoded_messages; ++i)
    {
        const ftx_candidate_t* cand = &candidates[i];
        ftx_message_t message;
        ftx_decode_status_t status;
        if (!ftx_decode_candidate(wf, cand, kLDPC_iterations, &message, &status))
            continue;

        /* suppress duplicates of the same payload */
        int idx = message.hash % kMax_decoded_messages;
        bool duplicate = false;
        while (decoded_hashtable[idx] != NULL)
        {
            if ((decoded_hashtable[idx]->hash == message.hash) && (0 == memcmp(decoded_hashtable[idx]->payload, message.payload, sizeof(message.payload))))
            {
                duplicate = true;
                break;
            }
            idx = (idx + 1) % kMax_decoded_messages;
        }
        if (duplicate)
            continue;
        memcpy(&decoded[idx], &message, sizeof(message));
        decoded_hashtable[idx] = &decoded[idx];

        char text[FTX_MAX_MESSAGE_LENGTH];
        ftx_message_offsets_t offsets;
        if (ftx_message_decode(&message, &hash_if, text, &offsets) != FTX_MESSAGE_RC_OK)
            continue;

        openft_decode_t* d = &out[num_out++];
        d->freq_hz = (mon->min_bin + cand->freq_offset + (float)cand->freq_sub / wf->freq_osr) / mon->symbol_period;
        d->time_sec = (cand->time_offset + (float)cand->time_sub / wf->time_osr) * mon->symbol_period;
        d->snr = cand->score * 0.5f; /* rough estimate, same as ft8_lib demo */
        strncpy(d->text, text, sizeof(d->text) - 1);
        d->text[sizeof(d->text) - 1] = '\0';
    }
    hashtable_cleanup(kCallsign_max_age);
    return num_out;
}

int openft_ft8lib_decode(int is_ft4, const float* samples, int num_samples, int sample_rate,
                         openft_decode_t* out, int max_out)
{
    if (samples == NULL || out == NULL || num_samples <= 0 || sample_rate <= 0 || max_out <= 0)
        return -1;

    monitor_t mon;
    monitor_config_t cfg = {
        .f_min = 200,
        .f_max = 3000,
        .sample_rate = sample_rate,
        .time_osr = kTime_osr,
        .freq_osr = kFreq_osr,
        .protocol = is_ft4 ? FTX_PROTOCOL_FT4 : FTX_PROTOCOL_FT8
    };
    monitor_init(&mon, &cfg);
    for (int pos = 0; pos + mon.block_size <= num_samples; pos += mon.block_size)
        monitor_process(&mon, samples + pos); /* stops filling once the slot is full */

    int n = decode_waterfall(&mon, out, max_out);
    monitor_free(&mon);
    return n;
}

/* ---- encoding (adapted from ft8_lib demo/gen_ft8.c) ---- */

#define FT8_SYMBOL_BT 2.0f
#define FT4_SYMBOL_BT 1.0f
#define GFSK_CONST_K 5.336446f /* pi * sqrt(2 / log(2)) */

static void gfsk_pulse(int n_spsym, float symbol_bt, float* pulse)
{
    for (int i = 0; i < 3 * n_spsym; ++i)
    {
        float t = i / (float)n_spsym - 1.5f;
        float arg1 = GFSK_CONST_K * symbol_bt * (t + 0.5f);
        float arg2 = GFSK_CONST_K * symbol_bt * (t - 0.5f);
        pulse[i] = (erff(arg1) - erff(arg2)) / 2;
    }
}

/* Heap buffers instead of the demo's VLAs: MSVC has no VLAs. */
static int synth_gfsk(const uint8_t* symbols, int n_sym, float f0, float symbol_bt, float symbol_period,
                      int signal_rate, float* signal)
{
    int n_spsym = (int)(0.5f + signal_rate * symbol_period);
    int n_wave = n_sym * n_spsym;
    float dphi_peak = (float)(2 * M_PI / n_spsym);
    float* dphi = malloc(sizeof(float) * (size_t)(n_wave + 2 * n_spsym));
    float* pulse = malloc(sizeof(float) * (size_t)(3 * n_spsym));
    if (dphi == NULL || pulse == NULL)
    {
        free(dphi);
        free(pulse);
        return -1;
    }

    for (int i = 0; i < n_wave + 2 * n_spsym; ++i)
        dphi[i] = (float)(2 * M_PI * f0 / signal_rate);

    gfsk_pulse(n_spsym, symbol_bt, pulse);
    for (int i = 0; i < n_sym; ++i)
    {
        int ib = i * n_spsym;
        for (int j = 0; j < 3 * n_spsym; ++j)
            dphi[j + ib] += dphi_peak * symbols[i] * pulse[j];
    }
    /* dummy symbols at both ends, equal to the first and last tone */
    for (int j = 0; j < 2 * n_spsym; ++j)
    {
        dphi[j] += dphi_peak * pulse[j + n_spsym] * symbols[0];
        dphi[j + n_sym * n_spsym] += dphi_peak * pulse[j] * symbols[n_sym - 1];
    }

    float phi = 0;
    for (int k = 0; k < n_wave; ++k)
    {
        signal[k] = sinf(phi);
        phi = fmodf(phi + dphi[k + n_spsym], (float)(2 * M_PI));
    }

    /* soften the first and last symbol edges */
    int n_ramp = n_spsym / 8;
    for (int i = 0; i < n_ramp; ++i)
    {
        float env = (float)((1 - cos(2 * M_PI * i / (2 * n_ramp))) / 2);
        signal[i] *= env;
        signal[n_wave - 1 - i] *= env;
    }

    free(dphi);
    free(pulse);
    return n_wave;
}

int openft_ft8lib_encode(int is_ft4, const char* text, float freq_hz, int sample_rate,
                         float* out, int max_samples)
{
    if (text == NULL || out == NULL || sample_rate <= 0 || max_samples <= 0)
        return -1;

    ftx_message_t msg;
    if (ftx_message_encode(&msg, &hash_if, text) != FTX_MESSAGE_RC_OK)
        return -2;

    uint8_t tones[FT4_NN > FT8_NN ? FT4_NN : FT8_NN];
    int num_tones = is_ft4 ? FT4_NN : FT8_NN;
    float symbol_period = is_ft4 ? FT4_SYMBOL_PERIOD : FT8_SYMBOL_PERIOD;
    float symbol_bt = is_ft4 ? FT4_SYMBOL_BT : FT8_SYMBOL_BT;
    if (is_ft4)
        ft4_encode(msg.payload, tones);
    else
        ft8_encode(msg.payload, tones);

    int n_spsym = (int)(0.5f + sample_rate * symbol_period);
    if (num_tones * n_spsym > max_samples)
        return -3;
    return synth_gfsk(tones, num_tones, freq_hz, symbol_bt, symbol_period, sample_rate, out);
}
