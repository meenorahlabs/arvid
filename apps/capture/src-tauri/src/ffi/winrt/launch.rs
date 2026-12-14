//! The launch itself: build the Uri and the launcher options, start `LaunchUriForResultsAsync`, poll it, and read the
//! result set. The interfaces, guards and IIDs it uses are declared in the parent module.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use windows_sys::core::HRESULT;
use windows_sys::core::HSTRING;
use windows_sys::Win32::Foundation::E_ABORT;

use super::*;
use crate::ffi::launched::{slot_for, FailedAt, LaunchFailure, LaunchResult, NumberSlot, RawNumber};

/// The error of a call, named with the step it belongs to.
fn at(step: FailedAt) -> impl Fn(HRESULT) -> LaunchFailure {
    move |hresult| LaunchFailure { hresult, failed_at: step }
}

/// A number value: its `PropertyType` (when it can be read) and the number as the getter of that kind read it. A
/// kind with no getter, or a getter that fails, gives the kind alone.
fn number_of(value: &Iface) -> (Option<i32>, Option<RawNumber>) {
    let Ok(pv) = value.query(&IID_PROPERTY_VALUE) else {
        return (None, None);
    };
    // SAFETY: `pv` is a live IPropertyValue; each getter is called once, for the kind it belongs to, with an out
    // variable of its own type.
    unsafe {
        let vt = vtable::<PropertyValue>(pv.0);
        let mut kind = 0;
        if check((vt.kind)(pv.0, &mut kind)).is_err() {
            return (None, None);
        }
        let number = match slot_for(kind) {
            None => None,
            Some(NumberSlot::U8) => {
                let mut n = 0u8;
                check((vt.get_u8)(pv.0, &mut n)).ok().map(|_| RawNumber::UInt(n.into()))
            }
            Some(NumberSlot::I16) => {
                let mut n = 0i16;
                check((vt.get_i16)(pv.0, &mut n)).ok().map(|_| RawNumber::Int(n.into()))
            }
            Some(NumberSlot::U16) => {
                let mut n = 0u16;
                check((vt.get_u16)(pv.0, &mut n)).ok().map(|_| RawNumber::UInt(n.into()))
            }
            Some(NumberSlot::I32) => {
                let mut n = 0i32;
                check((vt.get_i32)(pv.0, &mut n)).ok().map(|_| RawNumber::Int(n.into()))
            }
            Some(NumberSlot::U32) => {
                let mut n = 0u32;
                check((vt.get_u32)(pv.0, &mut n)).ok().map(|_| RawNumber::UInt(n.into()))
            }
            Some(NumberSlot::I64) => {
                let mut n = 0i64;
                check((vt.get_i64)(pv.0, &mut n)).ok().map(|_| RawNumber::Int(n))
            }
            Some(NumberSlot::U64) => {
                let mut n = 0u64;
                check((vt.get_u64)(pv.0, &mut n)).ok().map(|_| RawNumber::UInt(n))
            }
            Some(NumberSlot::Single) => {
                let mut n = 0f32;
                check((vt.get_single)(pv.0, &mut n)).ok().map(|_| RawNumber::Float(n.into()))
            }
            Some(NumberSlot::Double) => {
                let mut n = 0f64;
                check((vt.get_double)(pv.0, &mut n)).ok().map(|_| RawNumber::Float(n))
            }
            Some(NumberSlot::Text) => {
                let mut h: HSTRING = std::ptr::null_mut();
                check((vt.get_string)(pv.0, &mut h)).ok().map(|_| RawNumber::Text(Hs(h).text()))
            }
        };
        (Some(kind), number)
    }
}

fn string_of(value: &Iface) -> Option<String> {
    let pv = value.query(&IID_PROPERTY_VALUE).ok()?;
    // SAFETY: `pv` is a live IPropertyValue.
    unsafe {
        let vt = vtable::<PropertyValue>(pv.0);
        let mut kind = 0;
        check((vt.kind)(pv.0, &mut kind)).ok()?;
        if kind != PROPERTY_STRING {
            return None;
        }
        let mut h: HSTRING = std::ptr::null_mut();
        check((vt.get_string)(pv.0, &mut h)).ok()?;
        Some(Hs(h).text())
    }
}

/// Reads the result set (a ValueSet) through its pairs: every key name, and the values of `code` and `reason` only.
fn read_set(set: &Iface) -> Result<(Option<i32>, Option<RawNumber>, Option<String>, Vec<String>), HRESULT> {
    let (mut code_kind, mut code, mut reason, mut keys) = (None, None, None, vec![]);
    if set.is_null() {
        return Ok((code_kind, code, reason, keys));
    }
    let iterable = set.query(&IID_PAIR_ITERABLE)?;
    let mut raw = std::ptr::null_mut();
    // SAFETY: every pointer below is a live interface obtained from the one before it and released by its guard.
    unsafe {
        check((vtable::<Iterable>(iterable.0).first)(iterable.0, &mut raw))?;
        let it = Iface(raw);
        loop {
            let mut has = 0u8;
            check((vtable::<PairIterator>(it.0).has_current)(it.0, &mut has))?;
            if has == 0 {
                break;
            }
            let mut pair_raw = std::ptr::null_mut();
            check((vtable::<PairIterator>(it.0).current)(it.0, &mut pair_raw))?;
            let pair = Iface(pair_raw);
            let mut key_raw: HSTRING = std::ptr::null_mut();
            check((vtable::<KeyValuePair>(pair.0).key)(pair.0, &mut key_raw))?;
            let key = Hs(key_raw).text();
            if key == "code" || key == "reason" {
                let mut value_raw = std::ptr::null_mut();
                if check((vtable::<KeyValuePair>(pair.0).value)(pair.0, &mut value_raw)).is_ok() {
                    let value = Iface(value_raw);
                    if !value.is_null() {
                        if key == "code" {
                            (code_kind, code) = number_of(&value);
                        } else {
                            reason = string_of(&value);
                        }
                    }
                }
            }
            keys.push(key);
            let mut moved = 0u8;
            check((vtable::<PairIterator>(it.0).move_next)(it.0, &mut moved))?;
        }
    }
    Ok((code_kind, code, reason, keys))
}

/// Launches `uri` in the app of `package_family` for its result and waits for it, on the calling thread (which
/// joins the multithreaded apartment). The wait polls every 50 ms; when `cancel` turns true the operation is
/// cancelled and the answer is `E_ABORT` at the `wait` step. An error names the step that failed beside its HRESULT.
pub(crate) fn launch_for_results(hwnd: isize, uri: &str, package_family: &str, cancel: &AtomicBool) -> Result<LaunchResult, LaunchFailure> {
    // SAFETY: every call below passes pointers that stay alive for the call; every interface and string is owned by a guard.
    unsafe {
        let init = RoInitialize(RO_INIT_MULTITHREADED);
        if init < 0 && init != RPC_E_CHANGED_MODE {
            return Err(at(FailedAt::Init)(init));
        }
        let uri_factory = factory("Windows.Foundation.Uri", &IID_URI_FACTORY).map_err(at(FailedAt::Uri))?;
        let uri_text = Hs::new(uri).map_err(at(FailedAt::Uri))?;
        let mut raw = std::ptr::null_mut();
        check((vtable::<UriFactory>(uri_factory.0).create_uri)(uri_factory.0, uri_text.0, &mut raw)).map_err(at(FailedAt::Uri))?;
        let uri_object = Iface(raw);

        let options_factory = factory("Windows.System.LauncherOptions", &IID_ACTIVATION_FACTORY).map_err(at(FailedAt::Options))?;
        let mut raw = std::ptr::null_mut();
        check((vtable::<ActivationFactory>(options_factory.0).activate_instance)(options_factory.0, &mut raw))
            .map_err(at(FailedAt::Options))?;
        let instance = Iface(raw);
        let options = instance.query(&IID_LAUNCHER_OPTIONS).map_err(at(FailedAt::Options))?;
        let options2 = instance.query(&IID_LAUNCHER_OPTIONS2).map_err(at(FailedAt::Options))?;
        let family = Hs::new(package_family).map_err(at(FailedAt::Family))?;
        check((vtable::<LauncherOptions2>(options2.0).set_target_application_package_family_name)(options2.0, family.0))
            .map_err(at(FailedAt::Family))?;
        let window = instance.query(&IID_INITIALIZE_WITH_WINDOW).map_err(at(FailedAt::Window))?;
        check((vtable::<InitializeWithWindow>(window.0).initialize)(window.0, hwnd)).map_err(at(FailedAt::Window))?;

        let statics = factory("Windows.System.Launcher", &IID_LAUNCHER_STATICS2).map_err(at(FailedAt::Launch))?;
        let mut raw = std::ptr::null_mut();
        check((vtable::<LauncherStatics2>(statics.0).launch_uri_for_results_async)(statics.0, uri_object.0, options.0, &mut raw))
            .map_err(at(FailedAt::Launch))?;
        let operation = Iface(raw);
        let info = operation.query(&IID_ASYNC_INFO).map_err(at(FailedAt::Launch))?;

        loop {
            if cancel.load(Ordering::SeqCst) {
                (vtable::<AsyncInfo>(info.0).cancel)(info.0);
                return Err(at(FailedAt::Wait)(E_ABORT));
            }
            let mut status = ASYNC_STARTED;
            check((vtable::<AsyncInfo>(info.0).status)(info.0, &mut status)).map_err(at(FailedAt::Wait))?;
            if status == ASYNC_CANCELED {
                return Err(at(FailedAt::Wait)(E_ABORT));
            }
            if status != ASYNC_STARTED {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }

        let mut raw = std::ptr::null_mut();
        check((vtable::<AsyncOperation>(operation.0).get_results)(operation.0, &mut raw)).map_err(at(FailedAt::Results))?;
        let result = Iface(raw);
        let mut status = 3;
        check((vtable::<LaunchUriResultVtbl>(result.0).status)(result.0, &mut status)).map_err(at(FailedAt::Status))?;
        let mut set_raw = std::ptr::null_mut();
        check((vtable::<LaunchUriResultVtbl>(result.0).result)(result.0, &mut set_raw)).map_err(at(FailedAt::Set))?;
        let set = Iface(set_raw);
        let (code_kind, code, reason, keys) = read_set(&set).map_err(at(FailedAt::Set))?;
        Ok(LaunchResult { status, code_kind, code, reason, keys })
    }
}
