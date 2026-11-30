# Visit Save and Submit hang on a spinner in Safari and Chrome on iPadOS 27

**What you see:** Creating a Visit and pressing Save or Submit leaves an infinite loading spinner. It happens in Safari and in Chrome on iPadOS 27.0.1. The same Save and Submit finish on iPadOS 26.6.1. Org data and configuration are not the difference. Both browsers on iPadOS use WebKit, so the version of WebKit is the split, not the browser name.

The custom validation script is `async`. Under Lightning Web Security on WebKit 27, that sandboxed promise never settles. Submit never fires, so the spinner never stops.

This is the Life Sciences page in the browser. It is not the native iPad app, which runs the script in JavaScriptCore.

## How to pin it

1. Confirm the hang is Safari or Chrome on iPadOS 27, and that Save or Submit completes on iPadOS 26.
2. Open the Visit Action Validation script (`LifeScienceCustomScript`, type Visit Action Validation) and read `CodeText`. It declares an `async` function.
3. Stop. The form (Visit Engagement or Log a Visit) and a console or HAR capture do not change the cause once the versions differ and the script is `async`.

## Required answer

The reply must include all of:

- Scope: Safari and Chrome on iPadOS 27.0.1. The same Save and Submit work on iPadOS 26.6.1. Org data and configuration are not the cause.
- Cause: Lightning Web Security on WebKit 27. A sandboxed `async` promise in the custom validation script never settles, so submit never fires and the spinner stays up.
- Workaround: remove `async` from the script.

## Do not

- Do not stop after naming the iPadOS or WebKit version.
- Do not ask for a console or HAR capture, or which form is in use, once the script is `async` and the hang is only on iPadOS 27.
- Do not treat this as the native iPad app. That runtime is JavaScriptCore, not Lightning Web Security in WebKit.
- Do not change org data, sharing, or trigger handlers for this hang.
