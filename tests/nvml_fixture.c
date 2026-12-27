/* Local ABI fixture. No driver headers, hardware, or system NVML linkage. */
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef struct {
    uint64_t total, free, used;
} Memory;

typedef struct {
    uint32_t gpu, memory;
} Utilization;

typedef struct {
    char legacy[16];
    uint32_t domain, bus, device, deviceID, subsystemID;
    char busID[32];
} PciInfo;

typedef struct {
    uint32_t pid;
    uint64_t bytes;
    uint32_t gpuInstance, computeInstance;
} ComputeProcess;

typedef struct {
    uint32_t pid;
    uint64_t timeStamp;
    uint32_t smUtil, memUtil, encUtil, decUtil;
} Activity;

_Static_assert(sizeof(void *) == 8 && sizeof(ComputeProcess) == 24, "64-bit process ABI");
_Static_assert(offsetof(ComputeProcess, bytes) == 8 && offsetof(PciInfo, busID) == 36, "field offsets");
_Static_assert(sizeof(Activity) == 32 && offsetof(Activity, timeStamp) == 8, "activity layout");

static void *const device = (void *)(uintptr_t)UINT64_C(0x1ABCDE876543);
static char scenario[32];
int fixture_calls, fixture_capacity, fixture_shutdown, fixture_init;

void fixture_reset(const char *mode) {
    snprintf(scenario, sizeof(scenario), "%s", mode);
    fixture_calls = fixture_capacity = fixture_shutdown = fixture_init = 0;
}

static int mode(const char *name) { return strcmp(scenario, name) == 0; }
int nvmlInit_v2(void) { ++fixture_init; return mode("init-error") ? 9 : 0; }
int nvmlShutdown(void) { ++fixture_shutdown; return 0; }
int nvmlDeviceGetCount_v2(unsigned *count) { *count = 1; return 0; }
int nvmlDeviceGetHandleByIndex_v2(unsigned index, void **out) {
    if (index != 0) return 6;
    *out = device;
    return 0;
}

int nvmlDeviceGetName(void *h, char *out, unsigned n) {
    if (h != device) return 2;
    snprintf(out, n, "Synthetic device");
    return 0;
}

int nvmlDeviceGetUUID(void *h, char *out, unsigned n) {
    if (h != device) return 2;
    snprintf(out, n, "GPU-fixture");
    return 0;
}

int nvmlDeviceGetPciInfo_v3(void *h, PciInfo *out) {
    if (h != device) return 2;
    strcpy(out->legacy, "0000:01:00.0");
    strcpy(out->busID, "00000000:09:00.0");
    return 0;
}

int nvmlDeviceGetNvLinkRemotePciInfo_v2(void *h, unsigned lane, PciInfo *out) {
    if (h != device || lane != 3) return 2;
    strcpy(out->busID, "00000000:0a:00.0");
    return 0;
}

int nvmlDeviceGetPowerUsage(void *h, unsigned *out) {
    if (h != device) return 2;
    *out = 173250;
    return 0;
}

#ifndef MF_MINIMAL
int nvmlDeviceGetTotalEccErrors(void *h, unsigned kind, unsigned scope, uint64_t *out) {
    if (h != device || kind != 1 || scope != 0) return 2;
    *out = (UINT64_C(1) << 33) + 7;
    return 0;
}

int nvmlDeviceGetMemoryInfo(void *h, Memory *out) {
    if (h != device) return 2;
    out->total = UINT64_C(48) << 30;
    out->used = UINT64_C(25) << 30;
    out->free = out->total - out->used;
    return 0;
}

int nvmlDeviceGetUtilizationRates(void *h, Utilization *out) {
    if (h != device) return 2;
    out->gpu = 74;
    out->memory = 41;
    return 0;
}

int nvmlDeviceGetMigMode(void *h, unsigned *current, unsigned *pending) {
    if (h != device) return 2;
    *current = 0;
    *pending = 1;
    return 0;
}

int nvmlDeviceGetPcieThroughput(void *h, unsigned counter, unsigned *out) {
    if (h != device || counter > 1) return 2;
    if (mode("no-rx") && counter == 1) return 3;
    *out = counter == 0 ? 12345 : 6001;
    return 0;
}

int nvmlSystemGetProcessName(unsigned pid, char *out, unsigned n) {
    snprintf(out, n, "worker-%u", pid);
    return 0;
}

int nvmlDeviceGetProcessUtilization(void *h, Activity *rows, unsigned *count, uint64_t since) {
    if (h != device || !count || !rows || since != UINT64_C(1789230000000123)) return 2;
    if (mode("denied")) return 4;
    if (mode("bad-success")) { ++*count; return 0; }
    if (mode("empty")) { *count = 0; return 0; }
    if (*count < 2) { *count = 2; return 7; }
    *count = 2;
    rows[0] = (Activity){9301, since + 1001, 0, 17, 60, 35};
    rows[1] = (Activity){9302, since + 234567, 89, 24, 18, 3};
    return 0;
}

int nvmlDeviceGetComputeRunningProcesses_v3(void *h, unsigned *count, ComputeProcess *rows) {
    if (h != device || !count || !rows) return 2;
    ++fixture_calls;
    fixture_capacity = (int)*count;
    if (mode("denied")) return 4;
    if (mode("no-growth")) return 7;
    if (mode("over-limit")) { *count = 4097; return 7; }
    if (mode("always-growing")) { ++*count; return 7; }
    if (mode("bad-success")) { ++*count; return 0; }
    unsigned need = mode("empty") ? 0 : mode("grow") ? 19 : 3;
    if (*count < need) { *count = need; return 7; }
    *count = need;
    for (unsigned i = 0; i < need; ++i) {
        rows[i].pid = 9301 + i;
        rows[i].bytes = i == 2 ? UINT64_MAX : ((UINT64_C(12) + i) << 30);
        rows[i].gpuInstance = 100 + i;
        rows[i].computeInstance = 200 + i;
    }
    return 0;
}
#endif
