// Anode Studio web build: ONE WebAssembly module with ONE shared pool of the 8 built-in wavetables
// (~42 MB) and THREE SynthEngine channels (Bass, Chords, Lead). Opening three anode.wasm instances
// would build the pool three times; here every channel points at the same const tables.
//
// Same rules as anode_wasm.cpp: single-threaded, studio_process() never allocates, allocating work
// (init, table building, user-table buffers) runs from message handlers.
//
// Timing: every note event carries a sample offset inside the next block (0 ... n-1), so the
// AudioWorklet (live) and the export Worker (offline) feed the engine sample-accurately without
// splitting blocks: SynthEngine::process() already renders up to each event's offset.
//
// Sleep: a channel with no sounding voice, no queued event and a silent output for ~1 s stops
// being rendered (its output is zero-filled) until the next event arrives. Parameter changes do
// not wake it: they are applied on the next rendered block.

#include <emscripten/emscripten.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <vector>

#include "InstrumentTables.h"
#include "ParamSpec.h"
#include "SynthEngine.h"
#include "../anode/src/plugin/Presets.h"

using namespace anode;

namespace
{
constexpr int kChannels = 3;
constexpr int kMaxEvents = 256;
constexpr int kNumBuiltins = dsp::WavetableBuilder::kNumBuiltins;
constexpr float kSilence = 1.0e-5f; // -100 dBFS

// Per-channel polyphony ceilings (Bass, Chords, Lead). Presets cannot exceed them.
constexpr int kDefaultMaxVoices[kChannels] = { 2, 6, 4 };

struct Channel
{
    std::unique_ptr<dsp::SynthEngine> engine;
    float values[spec::kNumParams] {};
    bool  paramsDirty = true;
    int   maxVoices = 4;
    dsp::EngineParams engineParams;

    std::unique_ptr<dsp::Wavetable> user[2], userPending[2];

    dsp::MidiEvent events[kMaxEvents];
    int numEvents = 0;

    bool  asleep = true;      // a fresh channel has nothing to render
    bool  sleepEnabled = true;
    int   silentFrames = 0;
    float peak = 0.0f;        // max |sample| since the last studio_take_peak()
    int   renderedBlocks = 0; // counters for the load meter / benchmark
    int   skippedBlocks = 0;
};

struct State
{
    double sampleRate = 48000.0;
    int sleepAfterFrames = 48000;
    std::unique_ptr<dsp::Wavetable> builtins[kNumBuiltins];
    Channel ch[kChannels];
    dsp::Transport transport;
    std::unique_ptr<dsp::Wavetable> importScratch;
};

State& st()
{
    static State s;
    return s;
}

Channel* chan (int c) { return c >= 0 && c < kChannels ? &st().ch[c] : nullptr; }

/** Inserts keeping events ordered by offset (stable: same offset keeps arrival order). */
void pushEvent (int c, dsp::MidiEvent::Type type, int number, float value, int offset)
{
    auto* ch = chan (c);
    if (ch == nullptr || ch->numEvents >= kMaxEvents)
        return;
    dsp::MidiEvent e;
    e.type = type;
    e.number = static_cast<uint8_t> (dsp::clampTo (number, 0, 127));
    e.value = std::isfinite (value) ? value : 0.0f;
    e.sampleOffset = std::max (0, offset);
    int k = ch->numEvents++;
    while (k > 0 && ch->events[k - 1].sampleOffset > e.sampleOffset)
    {
        ch->events[k] = ch->events[k - 1];
        --k;
    }
    ch->events[k] = e;
    ch->asleep = false; // any event wakes the channel
    ch->silentFrames = 0;
}

const dsp::Wavetable* tableFor (const Channel& ch, int osc)
{
    const int choice = spec::tableChoice (ch.values, osc);
    if (choice == spec::kUserTableIndex)
        return ch.user[osc].get();
    return choice >= 0 && choice < kNumBuiltins ? st().builtins[choice].get() : nullptr;
}

float* rawSamples (dsp::Wavetable& wt) { return wt.frameData (0, 0) - 1; }
int    rawCount (const dsp::Wavetable& wt) { return static_cast<int> (wt.bytes() / sizeof (float)); }

int framesFromPcm (const float* mono, int length, std::vector<float>& frames)
{
    constexpr int frameLength = dsp::Wavetable::kBaseSize;
    length = std::min (length, dsp::Wavetable::kFrames * frameLength);
    if (length < 8)
        return 0;
    if (length >= frameLength)
    {
        const int count = length / frameLength;
        frames.assign (mono, mono + count * frameLength);
        return count;
    }
    frames.resize (frameLength);
    for (int i = 0; i < frameLength; ++i)
    {
        const double pos = i * static_cast<double> (length) / frameLength;
        const int i0 = static_cast<int> (pos);
        const double t = pos - i0;
        frames[static_cast<size_t> (i)] = static_cast<float> ((1.0 - t) * mono[i0 % length] + t * mono[(i0 + 1) % length]);
    }
    return 1;
}

void applyParams (Channel& ch)
{
    spec::toEngineParams (ch.values, ch.engineParams);
    ch.engineParams.voices = std::min (ch.engineParams.voices, ch.maxVoices);
    ch.engine->setParameters (ch.engineParams);
    ch.paramsDirty = false;
}
} // namespace

extern "C" {

//-------------------------------------------------------------------------------------- lifecycle
EMSCRIPTEN_KEEPALIVE void* studio_alloc (int bytes) { return std::malloc (static_cast<size_t> (bytes)); }
EMSCRIPTEN_KEEPALIVE void  studio_free (void* p)    { std::free (p); }
EMSCRIPTEN_KEEPALIVE int   studio_num_channels()    { return kChannels; }

/** Creates the three engines (tables: call studio_build_table for 0 ... 7). */
EMSCRIPTEN_KEEPALIVE int studio_init (float sampleRate)
{
    auto& s = st();
    s.sampleRate = sampleRate;
    s.sleepAfterFrames = static_cast<int> (sampleRate); // ~1 s of silence
    for (int c = 0; c < kChannels; ++c)
    {
        auto& ch = s.ch[c];
        ch.engine = std::make_unique<dsp::SynthEngine>();
        ch.maxVoices = kDefaultMaxVoices[c];
        spec::setDefaults (ch.values);
        spec::toEngineParams (ch.values, ch.engineParams);
        ch.engineParams.voices = std::min (ch.engineParams.voices, ch.maxVoices);
        ch.engine->setParameters (ch.engineParams);
        ch.engine->prepare (static_cast<double> (sampleRate));
        ch.paramsDirty = true;
        ch.numEvents = 0;
        ch.asleep = true;
        ch.silentFrames = 0;
    }
    return 0;
}

EMSCRIPTEN_KEEPALIVE int studio_num_tables() { return kNumBuiltins; }

/** Builds shared built-in table i (~5.25 MB) once for all channels. 1 = built now, 0 = already. */
EMSCRIPTEN_KEEPALIVE int studio_build_table (int i)
{
    auto& s = st();
    if (i < 0 || i >= kNumBuiltins || s.builtins[i] != nullptr)
        return 0;
    auto wt = std::make_unique<dsp::Wavetable>();
    dsp::WavetableBuilder::builtin (*wt, i);
    s.builtins[i] = std::move (wt);
    return 1;
}

EMSCRIPTEN_KEEPALIVE int studio_tables_ready()
{
    for (const auto& t : st().builtins)
        if (t == nullptr)
            return 0;
    return 1;
}

EMSCRIPTEN_KEEPALIVE const char* studio_table_name (int i)
{
    return i >= 0 && i <= spec::kUserTableIndex ? spec::kTableChoices[i] : "";
}

/** Renders n frames of channel c into L / R. Returns 1 if rendered, 0 if skipped (asleep). */
EMSCRIPTEN_KEEPALIVE int studio_process (int c, float* L, float* R, int n)
{
    auto* chp = chan (c);
    if (chp == nullptr || n <= 0)
        return 0;
    auto& ch = *chp;
    if (ch.engine == nullptr || (ch.asleep && ch.numEvents == 0))
    {
        std::memset (L, 0, sizeof (float) * static_cast<size_t> (n));
        std::memset (R, 0, sizeof (float) * static_cast<size_t> (n));
        ch.numEvents = 0;
        ++ch.skippedBlocks;
        return 0;
    }

    if (ch.paramsDirty)
        applyParams (ch);

    // offsets beyond this block are clamped into it (the caller schedules per block)
    for (int e = 0; e < ch.numEvents; ++e)
        ch.events[e].sampleOffset = std::min (ch.events[e].sampleOffset, n - 1);

    ch.engine->setTables (tableFor (ch, 0), tableFor (ch, 1));
    ch.engine->process (L, R, n, ch.events, ch.numEvents, st().transport);
    ch.numEvents = 0;
    ++ch.renderedBlocks;

    float peak = 0.0f;
    for (int i = 0; i < n; ++i)
        peak = std::max (peak, std::max (std::fabs (L[i]), std::fabs (R[i])));
    ch.peak = std::max (ch.peak, peak);

    if (ch.sleepEnabled && peak < kSilence && ch.engine->getActiveVoiceCount() == 0)
    {
        ch.silentFrames += n;
        if (ch.silentFrames >= st().sleepAfterFrames)
            ch.asleep = true;
    }
    else
        ch.silentFrames = 0;
    return 1;
}

EMSCRIPTEN_KEEPALIVE int   studio_is_asleep (int c)            { auto* ch = chan (c); return ch != nullptr && ch->asleep ? 1 : 0; }
EMSCRIPTEN_KEEPALIVE void  studio_set_sleep_enabled (int c, int on) { if (auto* ch = chan (c)) { ch->sleepEnabled = on != 0; if (! ch->sleepEnabled) ch->asleep = false; } }
EMSCRIPTEN_KEEPALIVE float studio_take_peak (int c)            { auto* ch = chan (c); if (ch == nullptr) return 0.0f; const float p = ch->peak; ch->peak = 0.0f; return p; }
EMSCRIPTEN_KEEPALIVE int   studio_rendered_blocks (int c)      { auto* ch = chan (c); return ch != nullptr ? ch->renderedBlocks : 0; }
EMSCRIPTEN_KEEPALIVE int   studio_skipped_blocks (int c)       { auto* ch = chan (c); return ch != nullptr ? ch->skippedBlocks : 0; }

//------------------------------------------------------------------------------------------- notes
// offset: sample position inside the NEXT studio_process() block of that channel.
EMSCRIPTEN_KEEPALIVE void studio_note_on (int c, int note, float velocity, int offset) { pushEvent (c, dsp::MidiEvent::noteOn, note, dsp::clampTo (velocity, 0.0f, 1.0f), offset); }
EMSCRIPTEN_KEEPALIVE void studio_note_off (int c, int note, int offset)                { pushEvent (c, dsp::MidiEvent::noteOff, note, 0.0f, offset); }
EMSCRIPTEN_KEEPALIVE void studio_all_notes_off (int c, int offset)                     { pushEvent (c, dsp::MidiEvent::allNotesOff, 0, 0.0f, offset); }
EMSCRIPTEN_KEEPALIVE void studio_controller (int c, int cc, float v)                   { pushEvent (c, dsp::MidiEvent::controller, cc, dsp::clampTo (v, 0.0f, 1.0f), 0); }
EMSCRIPTEN_KEEPALIVE void studio_pitch_bend (int c, float v)                           { pushEvent (c, dsp::MidiEvent::pitchBend, 0, dsp::clampTo (v, -1.0f, 1.0f), 0); }
EMSCRIPTEN_KEEPALIVE void studio_pressure (int c, float v)                             { pushEvent (c, dsp::MidiEvent::channelPressure, 0, dsp::clampTo (v, 0.0f, 1.0f), 0); }

/** Panic on every channel: drop queued events, sustain off, All Sound Off (hard stop). */
EMSCRIPTEN_KEEPALIVE void studio_panic()
{
    for (int c = 0; c < kChannels; ++c)
    {
        st().ch[c].numEvents = 0;
        pushEvent (c, dsp::MidiEvent::controller, 64, 0.0f, 0);
        pushEvent (c, dsp::MidiEvent::controller, 120, 1.0f, 0);
    }
}

EMSCRIPTEN_KEEPALIVE void studio_set_bpm (float bpm) { st().transport.bpm = dsp::clampTo (static_cast<double> (bpm), 20.0, 400.0); }

//-------------------------------------------------------------------------------------- parameters
EMSCRIPTEN_KEEPALIVE int         studio_param_count()        { return spec::kNumParams; }
EMSCRIPTEN_KEEPALIVE const char* studio_param_id (int i)     { return i >= 0 && i < spec::kNumParams ? spec::kParams[i].id : ""; }
EMSCRIPTEN_KEEPALIVE const char* studio_param_name (int i)   { return i >= 0 && i < spec::kNumParams ? spec::kParams[i].name : ""; }
EMSCRIPTEN_KEEPALIVE int         studio_param_kind (int i)   { return i >= 0 && i < spec::kNumParams ? static_cast<int> (spec::kParams[i].kind) : -1; }
EMSCRIPTEN_KEEPALIVE float       studio_param_min (int i)    { return i >= 0 && i < spec::kNumParams ? spec::kParams[i].lo : 0.0f; }
EMSCRIPTEN_KEEPALIVE float       studio_param_max (int i)    { return i >= 0 && i < spec::kNumParams ? spec::kParams[i].hi : 0.0f; }
EMSCRIPTEN_KEEPALIVE float       studio_param_default (int i){ return i >= 0 && i < spec::kNumParams ? spec::kParams[i].def : 0.0f; }
EMSCRIPTEN_KEEPALIVE const char* studio_param_choice (int i, int k)
{
    if (i < 0 || i >= spec::kNumParams || spec::kParams[i].choices == nullptr || k < 0 || k > static_cast<int> (spec::kParams[i].hi))
        return "";
    return spec::kParams[i].choices[k];
}

EMSCRIPTEN_KEEPALIVE void studio_set_param (int c, int i, float value)
{
    auto* ch = chan (c);
    if (ch == nullptr || i < 0 || i >= spec::kNumParams)
        return;
    ch->values[i] = spec::legalise (i, value);
    ch->paramsDirty = true;
}

EMSCRIPTEN_KEEPALIVE float studio_get_param (int c, int i)
{
    auto* ch = chan (c);
    return ch != nullptr && i >= 0 && i < spec::kNumParams ? ch->values[i] : 0.0f;
}

EMSCRIPTEN_KEEPALIVE void studio_set_max_voices (int c, int n)
{
    if (auto* ch = chan (c))
    {
        ch->maxVoices = dsp::clampTo (n, 1, dsp::SynthEngine::kMaxVoices);
        ch->paramsDirty = true;
    }
}
EMSCRIPTEN_KEEPALIVE int studio_get_max_voices (int c) { auto* ch = chan (c); return ch != nullptr ? ch->maxVoices : 0; }

//----------------------------------------------------------------------------------------- presets
EMSCRIPTEN_KEEPALIVE int         studio_preset_count()          { return static_cast<int> (factoryPresets().size()); }
EMSCRIPTEN_KEEPALIVE const char* studio_preset_name (int i)     { return i >= 0 && i < studio_preset_count() ? factoryPresets()[static_cast<size_t> (i)].name : ""; }
EMSCRIPTEN_KEEPALIVE const char* studio_preset_category (int i) { return i >= 0 && i < studio_preset_count() ? factoryPresets()[static_cast<size_t> (i)].category : ""; }
EMSCRIPTEN_KEEPALIVE int         studio_category_count()        { return kNumPresetCategories; }
EMSCRIPTEN_KEEPALIVE const char* studio_category_name (int c)   { return c >= 0 && c < kNumPresetCategories ? kPresetCategories[c] : ""; }
EMSCRIPTEN_KEEPALIVE int         studio_browse_order (int k)
{
    const auto& order = presetBrowseOrder();
    return k >= 0 && k < static_cast<int> (order.size()) ? order[static_cast<size_t> (k)] : -1;
}

EMSCRIPTEN_KEEPALIVE int studio_load_preset (int c, int index)
{
    auto* ch = chan (c);
    if (ch == nullptr || index < 0 || index >= studio_preset_count())
        return 0;
    spec::setDefaults (ch->values);
    for (const auto& [id, value] : factoryPresets()[static_cast<size_t> (index)].values)
    {
        const int k = spec::indexOf (id);
        if (k >= 0)
            ch->values[k] = spec::legalise (k, value);
    }
    ch->paramsDirty = true;
    return 1;
}

//------------------------------------------------------------------------------ instrument tables
// A preset may name an instrument wavetable for the "User WAV" slot of an oscillator. The page
// gets its frames here (in a Worker) and installs them like an imported .wav.

/** Instrument table (index) that preset i puts into oscillator osc, -1 for none. */
EMSCRIPTEN_KEEPALIVE int studio_preset_table (int i, int osc)
{
    return i >= 0 && i < studio_preset_count() ? dsp::InstrumentTables::indexOf (factoryPresets()[static_cast<size_t> (i)].table (osc)) : -1;
}

EMSCRIPTEN_KEEPALIVE int         studio_instrument_count()      { return dsp::InstrumentTables::kCount; }
EMSCRIPTEN_KEEPALIVE const char* studio_instrument_name (int t) { return t >= 0 && t < dsp::InstrumentTables::kCount ? dsp::InstrumentTables::kNames[t] : ""; }
EMSCRIPTEN_KEEPALIVE int         studio_instrument_length()     { return dsp::InstrumentTables::kFramesPerTable * dsp::InstrumentTables::kFrameLength; }

/** Writes the frames of instrument table t (studio_instrument_length() floats) to dest. */
EMSCRIPTEN_KEEPALIVE int studio_instrument_frames (int t, float* dest)
{
    if (t < 0 || t >= dsp::InstrumentTables::kCount || dest == nullptr)
        return 0;
    const auto f = dsp::InstrumentTables::frames (t);
    std::memcpy (dest, f.data(), f.size() * sizeof (float));
    return static_cast<int> (f.size());
}

//------------------------------------------------------------------------------------ user tables
EMSCRIPTEN_KEEPALIVE int studio_table_float_count()
{
    static const int count = [] { dsp::Wavetable t; return rawCount (t); }();
    return count;
}

EMSCRIPTEN_KEEPALIVE int studio_import_build (const float* mono, int length)
{
    if (mono == nullptr || length <= 0)
        return -1;
    std::vector<float> frames;
    const int count = framesFromPcm (mono, length, frames);
    if (count == 0)
        return 0;
    auto& s = st();
    if (s.importScratch == nullptr)
        s.importScratch = std::make_unique<dsp::Wavetable>();
    dsp::WavetableBuilder::fromFrames (*s.importScratch, frames, dsp::Wavetable::kBaseSize, count);
    return count;
}

EMSCRIPTEN_KEEPALIVE float* studio_import_result()
{
    auto& s = st();
    return s.importScratch != nullptr ? rawSamples (*s.importScratch) : nullptr;
}

EMSCRIPTEN_KEEPALIVE float* studio_user_table_target (int c, int osc)
{
    auto* ch = chan (c);
    if (ch == nullptr || osc < 0 || osc > 1)
        return nullptr;
    if (ch->userPending[osc] == nullptr)
        ch->userPending[osc] = std::make_unique<dsp::Wavetable>();
    return rawSamples (*ch->userPending[osc]);
}

EMSCRIPTEN_KEEPALIVE void studio_user_table_commit (int c, int osc)
{
    auto* ch = chan (c);
    if (ch != nullptr && osc >= 0 && osc <= 1 && ch->userPending[osc] != nullptr)
        std::swap (ch->user[osc], ch->userPending[osc]);
}

//----------------------------------------------------------------------------------------- display
EMSCRIPTEN_KEEPALIVE int studio_active_voices (int c)   { auto* ch = chan (c); return ch != nullptr && ch->engine != nullptr ? ch->engine->getActiveVoiceCount() : 0; }
EMSCRIPTEN_KEEPALIVE int studio_latency_samples (int c) { auto* ch = chan (c); return ch != nullptr && ch->engine != nullptr ? ch->engine->getLatencySamples() : 0; }

} // extern "C"
