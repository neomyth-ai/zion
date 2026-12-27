use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

static PROCESS_IN_ECOQOS: AtomicBool = AtomicBool::new(false);

/// Engages or releases Windows 11 / 10 EcoQoS Efficiency Mode (`PROCESS_POWER_THROTTLING_EXECUTION_SPEED`)
/// so Zion drops to Efficiency Cores, minimal voltage, and `0.0%` background battery drain when unfocused or minimized.
pub fn set_process_ecoqos(enable: bool) -> bool {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::Threading::{
            GetCurrentProcess, ProcessPowerThrottling, SetPriorityClass, SetProcessInformation,
            BELOW_NORMAL_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS,
            PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            PROCESS_POWER_THROTTLING_STATE,
        };

        let proc = GetCurrentProcess();
        let state = PROCESS_POWER_THROTTLING_STATE {
            Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            StateMask: if enable {
                PROCESS_POWER_THROTTLING_EXECUTION_SPEED
            } else {
                0
            },
        };
        let ok = SetProcessInformation(
            proc,
            ProcessPowerThrottling,
            &state as *const _ as *const _,
            std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
        ) != 0;
        let _ = SetPriorityClass(
            proc,
            if enable {
                BELOW_NORMAL_PRIORITY_CLASS
            } else {
                NORMAL_PRIORITY_CLASS
            },
        );
        PROCESS_IN_ECOQOS.store(enable, Ordering::Relaxed);
        ok
    }
    #[cfg(not(windows))]
    {
        PROCESS_IN_ECOQOS.store(enable, Ordering::Relaxed);
        true
    }
}

pub fn is_process_ecoqos_active() -> bool {
    PROCESS_IN_ECOQOS.load(Ordering::Relaxed)
}

/// Gently trims unused private pages when Zion is unfocused or minimized so idle RAM stays tiny.
pub fn trim_working_set_gentle() {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::ProcessStatus::K32EmptyWorkingSet;
        use windows_sys::Win32::System::Threading::GetCurrentProcess;
        let _ = K32EmptyWorkingSet(GetCurrentProcess());
    }
}

/// Returns current Zion process Working Set RAM in bytes (`K32GetProcessMemoryInfo`).
pub fn current_process_working_set_bytes() -> u64 {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::ProcessStatus::{
            K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
        };
        use windows_sys::Win32::System::Threading::GetCurrentProcess;
        let mut pmc: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
        pmc.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        if K32GetProcessMemoryInfo(GetCurrentProcess(), &mut pmc, pmc.cb) != 0 {
            return pmc.WorkingSetSize as u64;
        }
    }
    0
}

/// Returns `(kernel_100ns + user_100ns)` CPU time consumed by the current Zion process (`GetProcessTimes`).
pub fn current_process_cpu_100ns() -> u64 {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::FILETIME;
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
        let mut create: FILETIME = std::mem::zeroed();
        let mut exit: FILETIME = std::mem::zeroed();
        let mut kernel: FILETIME = std::mem::zeroed();
        let mut user: FILETIME = std::mem::zeroed();
        if GetProcessTimes(
            GetCurrentProcess(),
            &mut create,
            &mut exit,
            &mut kernel,
            &mut user,
        ) != 0
        {
            let k = ((kernel.dwHighDateTime as u64) << 32) | (kernel.dwLowDateTime as u64);
            let u = ((user.dwHighDateTime as u64) << 32) | (user.dwLowDateTime as u64);
            return k.saturating_add(u);
        }
    }
    0
}

/// Measures actual Zion process CPU % across a quiescent `duration` window.
pub fn sample_self_idle_cpu_percent(duration: Duration) -> f64 {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get() as f64)
        .unwrap_or(1.0);
    let t0 = Instant::now();
    let c0 = current_process_cpu_100ns();
    std::thread::sleep(duration);
    let elapsed_ns = t0.elapsed().as_nanos() as f64;
    let c1 = current_process_cpu_100ns();
    if elapsed_ns <= 0.0 {
        return 0.0;
    }
    let cpu_ns = (c1.saturating_sub(c0) as f64) * 100.0;
    let pct = (cpu_ns / (elapsed_ns * cores)) * 100.0;
    (pct * 100.0).round() / 100.0
}

/// Applies Windows 11 Immersive Dark Titlebar (`DWMWA_USE_IMMERSIVE_DARK_MODE`) & dark studio caption tint (`#0B0E16`).
pub fn apply_dark_titlebar(hwnd_isize: isize) {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
        if hwnd_isize == 0 {
            return;
        }
        let hwnd = hwnd_isize as *mut core::ffi::c_void;
        let dark_on: i32 = 1;
        // DWMWA_USE_IMMERSIVE_DARK_MODE = 20 (fallback 19 on early Windows 10 20H1)
        let _ = DwmSetWindowAttribute(
            hwnd,
            20,
            &dark_on as *const _ as *const _,
            std::mem::size_of::<i32>() as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            19,
            &dark_on as *const _ as *const _,
            std::mem::size_of::<i32>() as u32,
        );
        // DWMWA_CAPTION_COLOR = 35 (COLORREF 0x00BBGGRR for #0B0E16 -> 0x00160E0B)
        let caption_color: u32 = 0x0016_0E0B;
        let _ = DwmSetWindowAttribute(
            hwnd,
            35,
            &caption_color as *const _ as *const _,
            std::mem::size_of::<u32>() as u32,
        );
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd_isize;
    }
}

/// Attaches stdout/stderr to the parent PowerShell/CMD terminal when `Zion.exe`
/// (compiled with `windows_subsystem = "windows"` for zero popup console in GUI mode)
/// is invoked with `--selftest`, `--version`, or `--help`.
pub fn attach_parent_console_if_needed() {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
        use windows_sys::Win32::System::Console::{
            AttachConsole, GetStdHandle, ATTACH_PARENT_PROCESS, STD_OUTPUT_HANDLE,
        };
        let out_h = GetStdHandle(STD_OUTPUT_HANDLE);
        if out_h.is_null() || out_h == INVALID_HANDLE_VALUE {
            let _ = AttachConsole(ATTACH_PARENT_PROCESS);
        }
    }
}
