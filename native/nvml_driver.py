"""Small optional adapter for the Linux driver's read-only NVML functions.

This file is prepended to the in-memory probe. Only load a system driver on
supported Linux ABIs. An absent module, driver or symbol must not prevent CLI
collection. Signatures: https://github.com/NVIDIA/go-nvml/blob/main/pkg/nvml/nvml.h
"""


def _nvml_path(machine):
    import os
    import stat
    dirs = {"x86_64": "x86_64-linux-gnu", "aarch64": "aarch64-linux-gnu"}
    if machine not in dirs:
        return None
    roots = ("/usr/lib/" + dirs[machine], "/usr/lib64", "/usr/lib")
    for folder in roots:
        path = os.path.realpath(folder + "/libnvidia-ml.so.1")
        if os.path.dirname(path) not in roots or not os.path.basename(path).startswith("libnvidia-ml.so."):
            continue
        try:
            # Reject user-writable replacements, including a writable parent.
            entry = path
            while entry != "/":
                meta = os.lstat(entry)
                expected = stat.S_ISREG if entry == path else stat.S_ISDIR
                if not expected(meta.st_mode) or meta.st_uid != 0 or meta.st_mode & 0o022:
                    break
                entry = os.path.dirname(entry)
            else:
                return path
        except OSError:
            continue
    return None


def _nvml_driver():
    import os
    import sys
    if sys.platform != "linux" or sys.maxsize != 2**63 - 1:
        raise ImportError()
    path = _nvml_path(os.uname().machine)
    if not path:
        raise ImportError()
    import ctypes
    return _nvml_adapter(ctypes.CDLL(path))


def _nvml_adapter(lib):
    from ctypes import (POINTER, Structure, byref, c_char, c_int, c_uint as U,
                        c_ulonglong as U64, c_void_p as Handle, create_string_buffer,
                        sizeof)

    class Memory(Structure):
        _fields_ = [("total", U64), ("free", U64), ("used", U64)]

    class Util(Structure):
        _fields_ = [("gpu", U), ("memory", U)]

    class Pci(Structure):
        _fields_ = [("legacy", c_char * 16), ("ids", U * 5), ("busId", c_char * 32)]

    class Process(Structure):
        _fields_ = [("pid", U), ("usedGpuMemory", U64), ("gpuInstance", U), ("computeInstance", U)]

    class Activity(Structure):
        _fields_ = [("pid", U), ("timeStamp", U64), ("smUtil", U), ("memUtil", U),
                    ("encUtil", U), ("decUtil", U)]

    if [sizeof(s) for s in (Handle, Memory, Util, Pci, Process, Activity)] != [8, 24, 8, 68, 24, 32]:
        raise ImportError()

    def bind(name, *types):
        func = getattr(lib, "nvml" + name, None)
        if func is not None:
            func.argtypes, func.restype = types, c_int
        return func

    def result(name, output, *types):
        func = bind(name, *types, POINTER(output))

        def read(*args):
            value = output()
            if func is not None and func(*args, byref(value)) == 0:
                return value if isinstance(value, Structure) else value.value
            return None
        return read

    def string(name, kind):
        func = bind(name, kind, POINTER(c_char), U)

        def read(item):
            data = create_string_buffer(256)
            if func is not None and func(item, data, sizeof(data)) == 0:
                return data.value
            return None
        return read

    class Driver:
        NVMLError = OSError
        NVML_TEMPERATURE_GPU = NVML_VOLATILE = NVML_PCIE_UTIL_TX_BYTES = 0
        NVML_CLOCK_SM = NVML_PCIE_UTIL_RX_BYTES = NVML_MEMORY_ERROR_TYPE_UNCORRECTED = 1
        NVML_CLOCK_MEM = 2

        def __init__(self):
            self.init = bind("Init_v2")
            self.nvmlShutdown = bind("Shutdown")
            self.nvmlDeviceGetCount = result("DeviceGetCount_v2", U)
            self.nvmlDeviceGetHandleByIndex = result("DeviceGetHandleByIndex_v2", Handle, U)
            self.nvmlSystemGetProcessName = string("SystemGetProcessName", U)
            self.nvmlDeviceGetName = string("DeviceGetName", Handle)
            self.nvmlDeviceGetUUID = string("DeviceGetUUID", Handle)
            self.nvmlDeviceGetMemoryInfo = result("DeviceGetMemoryInfo", Memory, Handle)
            self.nvmlDeviceGetUtilizationRates = result("DeviceGetUtilizationRates", Util, Handle)
            self.nvmlDeviceGetPciInfo = result("DeviceGetPciInfo_v3", Pci, Handle)
            self.nvmlDeviceGetNvLinkRemotePciInfo = result("DeviceGetNvLinkRemotePciInfo_v2", Pci, Handle, U)
            self.nvmlDeviceGetTotalEccErrors = result("DeviceGetTotalEccErrors", U64, Handle, U, U)
            for key in ("PowerUsage", "PowerManagementLimit", "CurrPcieLinkGeneration", "CurrPcieLinkWidth"):
                setattr(self, "nvmlDeviceGet" + key, result("DeviceGet" + key, U, Handle))
            for key in ("Temperature", "ClockInfo", "PcieThroughput"):
                setattr(self, "nvmlDeviceGet" + key, result("DeviceGet" + key, U, Handle, U))
            self.mig = bind("DeviceGetMigMode", Handle, POINTER(U), POINTER(U))
            self.running = bind("DeviceGetComputeRunningProcesses_v3", Handle, POINTER(U), POINTER(Process))
            self.activity = bind("DeviceGetProcessUtilization", Handle, POINTER(Activity), POINTER(U), U64)

        def nvmlInit(self):
            if not self.init or not self.nvmlShutdown or self.init() != 0:
                raise OSError()

        def nvmlDeviceGetMigMode(self, handle):
            current, pending = U(), U()
            if self.mig and self.mig(handle, byref(current), byref(pending)) == 0:
                return current.value, pending.value
            return None

        def nvmlDeviceGetProcessUtilization(self, handle, since):
            if self.activity:
                samples = (Activity * 256)()
                count = U(len(samples))
                if self.activity(handle, samples, byref(count), since) == 0 and count.value <= len(samples):
                    return samples[:count.value]
            return None

        def nvmlDeviceGetComputeRunningProcesses(self, handle):
            # Process lists can grow between calls. Avoid the legacy v1
            # stride and never report a truncated or unreadable list as idle.
            if not self.running:
                return None
            capacity = 16
            for _ in range(3):
                rows = (Process * capacity)()
                count = U(capacity)
                status = self.running(handle, byref(count), rows)
                if status == 0 and count.value <= capacity:
                    return rows[:count.value]
                if status != 7 or not capacity < count.value <= 4096:  # INSUFFICIENT_SIZE
                    return None
                capacity = min(4096, count.value + 8)
            return None

    return Driver()
