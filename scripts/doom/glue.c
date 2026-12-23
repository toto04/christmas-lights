// Platform layer for doomgeneric: Doom as a pure function of "one more tic", with no clock, files, input or window.
// The host (packages/engine/src/scenes/doom/wasm.ts) hands over the WAD, calls doom_tick() 35 times a second and gets
// every finished picture through frame(). Left alone, Doom plays the demos recorded in the WAD, forever.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "d_event.h"
#include "doomgeneric.h"
#include "doomstat.h"
#include "w_file.h"

#define IWAD "doom1.wad"

__attribute__((import_module("env"), import_name("frame"))) void host_frame(const pixel_t *pixels);

extern boolean singletics, advancedemo;
extern int demosequence, screenblocks, showMessages;

// ---------- WAD in memory (instead of w_file.c) ----------

static wad_file_t wad;

/** Room for the WAD; the host fills it before doom_start(). */
__attribute__((export_name("doom_wad"))) void *doom_wad(unsigned int length)
{
    wad.length = length;
    return wad.mapped = malloc(length);
}

wad_file_t *W_OpenFile(char *path) { return strstr(path, IWAD) ? &wad : NULL; }
void W_CloseFile(wad_file_t *file) {}

size_t W_Read(wad_file_t *file, unsigned int offset, void *buffer, size_t length)
{
    if (offset >= file->length) return 0;
    if (length > file->length - offset) length = file->length - offset;
    memcpy(buffer, file->mapped + offset, length);
    return length;
}

// linked with --wrap=M_FileExists: the WAD is the only file there is
boolean __wrap_M_FileExists(char *path) { return strstr(path, IWAD) != NULL; }

// ---------- doomgeneric callbacks ----------

// Time only passes while Doom waits for it. That happens in the melt between screens, which draws its ~35 frames
// inside a single doom_tick(); the host queues them.
static uint32_t now_ms = 1;

void DG_Init(void) {}
void DG_DrawFrame(void) { host_frame(DG_ScreenBuffer); }
void DG_SleepMs(uint32_t ms) { now_ms += ms; }
uint32_t DG_GetTicksMs(void) { return now_ms; }
int DG_GetKey(int *pressed, unsigned char *key) { return 0; }
void DG_SetWindowTitle(const char *title) {}

// ---------- entry points ----------

__attribute__((export_name("doom_start"))) void doom_start(void)
{
    static char *argv[] = { "doom", "-iwad", IWAD, "-nogui", "-nosound", NULL };
    singletics = true;  // one tic per call, whatever the clock says
    screenblocks = 11;  // the view fills the screen: no status bar
    showMessages = 0;
    doomgeneric_Create(5, argv);
}

__attribute__((export_name("doom_tick"))) void doom_tick(void)
{
    // title, demo1, credits, demo2, help, demo3: skip the two pages of text, nobody can read them on a tree
    if (advancedemo && (demosequence == 1 || demosequence == 3)) demosequence++;
    doomgeneric_Tick();
}

// what's going on, for tests: map, or 0 on the title screen
__attribute__((export_name("doom_map"))) int doom_map(void)
{
    return gamestate == GS_LEVEL ? gameepisode * 10 + gamemap : 0;
}
__attribute__((export_name("doom_kills"))) int doom_kills(void) { return players[consoleplayer].killcount; }
__attribute__((export_name("doom_health"))) int doom_health(void) { return players[consoleplayer].health; }
