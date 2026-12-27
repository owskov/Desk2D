//! AppKit Quit (including Cmd+Q) normally reaches Tao's applicationWillTerminate
//! after the opportunity to veto has passed. Queue Tauri's ordinary window close
//! instead, so the main event loop stays available for the save dialog and IPC.
use objc2::runtime::{AnyObject, Sel};
use objc2::{ffi, sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply as Reply};
use std::sync::OnceLock;

static CLOSE_MAIN: OnceLock<Box<dyn Fn() -> bool + Send + Sync>> = OnceLock::new();

extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: &NSApplication) -> Reply {
    match CLOSE_MAIN.get() {
        Some(close) if !close() => Reply::TerminateNow, // No main window left.
        _ => Reply::TerminateCancel, // Tauri owns the rest of the close, including Exit.
    }
}

pub fn install(close_main: impl Fn() -> bool + Send + Sync + 'static) -> Result<(), &'static str> {
    let mtm = MainThreadMarker::new().ok_or("Quit must be installed on the main thread")?;
    let app = NSApplication::sharedApplication(mtm);
    let delegate = app.delegate().ok_or("Missing application delegate")?;
    let object: &AnyObject = (*delegate).as_ref();
    let class = object.class();
    let selector = sel!(applicationShouldTerminate:);
    if class.instance_method(selector).is_some() {
        return Err("Application delegate already handles Quit");
    }
    CLOSE_MAIN
        .set(Box::new(close_main))
        .map_err(|_| "Quit already installed")?;
    // SAFETY: add only this absent optional method to Tao's existing delegate.
    // NSUInteger (Q on both supported 64-bit Macs), self, _cmd, NSApplication*.
    // The function pointer remains valid for the lifetime of the process.
    let added = unsafe {
        ffi::class_addMethod(
            std::ptr::from_ref(class).cast_mut(),
            selector,
            std::mem::transmute::<
                extern "C-unwind" fn(&AnyObject, Sel, &NSApplication) -> Reply,
                objc2::runtime::Imp,
            >(should_terminate),
            c"Q@:@".as_ptr(),
        )
    };
    if !added.as_bool() {
        return Err("Could not install applicationShouldTerminate:");
    }
    // Refresh optional delegate methods cached by AppKit. Keep Tao's URL handler.
    app.setDelegate(None);
    app.setDelegate(Some(&delegate));
    Ok(())
}
