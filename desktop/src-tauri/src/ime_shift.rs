//! 单独的 Shift 用来切换输入法的中英文。
//! WKWebView 的内容视图收到 `flagsChanged` 后不交给输入法。
//! 桌面壳在事件进网页之前先交给当前的文本输入上下文，再原样放行。
//! Shift+Enter 仍由页面看到。

use std::sync::Once;

const LEFT_SHIFT: u16 = 56;
const RIGHT_SHIFT: u16 = 60;
const CAPS_LOCK: usize = 1 << 16;
const SHIFT: usize = 1 << 17;
const DEVICE_INDEPENDENT: usize = 0xffff_0000;

/// 左/右 Shift 的按下或松开，且没有同时按着 Control、Option、Command。
/// Caps Lock 亮着也算单独的 Shift。
pub fn is_bare_shift(key_code: u16, raw_flags: usize) -> bool {
    if key_code != LEFT_SHIFT && key_code != RIGHT_SHIFT {
        return false;
    }
    let flags = raw_flags & DEVICE_INDEPENDENT & !CAPS_LOCK;
    flags == SHIFT || flags == 0
}

pub fn install() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        #[cfg(target_os = "macos")]
        install_macos();
    });
}

#[cfg(target_os = "macos")]
fn install_macos() {
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSEventMask, NSTextInputContext};

    let block = RcBlock::new(|event: NonNull<NSEvent>| -> *mut NSEvent {
        let ev = unsafe { event.as_ref() };
        if is_bare_shift(ev.keyCode(), ev.modifierFlags().0 as usize) {
            if let Some(mtm) = MainThreadMarker::new() {
                if let Some(ctx) = NSTextInputContext::currentInputContext(mtm) {
                    // 输入法看完这一下。事件继续进网页，修饰键状态还在。
                    let _handled = ctx.handleEvent(ev);
                }
            }
        }
        event.as_ptr()
    });
    // 监视器要活到进程结束。丢掉返回值会立刻卸掉。
    if let Some(monitor) = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::FlagsChanged, &block)
    } {
        std::mem::forget(monitor);
    }
}

#[cfg(test)]
mod tests {
    use super::is_bare_shift;

    const COMMAND: usize = 1 << 20;
    const OPTION: usize = 1 << 19;
    const CONTROL: usize = 1 << 18;

    #[test]
    fn left_or_right_shift_press_and_release() {
        assert!(is_bare_shift(56, 1 << 17));
        assert!(is_bare_shift(60, 1 << 17));
        assert!(is_bare_shift(56, 0));
        assert!(is_bare_shift(60, 0));
    }

    #[test]
    fn caps_lock_does_not_block_the_toggle() {
        assert!(is_bare_shift(56, (1 << 16) | (1 << 17)));
        assert!(is_bare_shift(60, 1 << 16));
    }

    #[test]
    fn chords_and_other_keys_stay_with_the_page() {
        assert!(!is_bare_shift(56, (1 << 17) | COMMAND));
        assert!(!is_bare_shift(56, (1 << 17) | OPTION));
        assert!(!is_bare_shift(56, (1 << 17) | CONTROL));
        assert!(!is_bare_shift(0, 1 << 17));
        assert!(!is_bare_shift(36, 0));
    }
}
