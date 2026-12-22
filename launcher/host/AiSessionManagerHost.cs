// AiSessionManagerHost.cs - native WebView2 host window for the AI CLI Session
// Manager. Its whole reason to exist is Windows taskbar identity: one process
// owns BOTH its window's AppUserModelID and (via make-shortcut.ps1) the
// launching shortcut's AppUserModelID, so the two match byte-for-byte and
// Windows draws app.ico for the taskbar group instead of the Edge logo. The
// Edge --app window can never do this (Chromium stamps its own per-URL AUMID);
// this host is Tier 1, with the Edge --app window kept as the fallback in
// launch.ps1.
//
// The host resolves NOTHING: launch.ps1 reads runtime.json, resolves the
// auto-picked port, builds http://127.0.0.1:<port>/ and passes it as args[0].
// There is no default or hardcoded port here. The host is a dumb window: it
// does not monitor or kill the backend. Backend lifetime stays bound to UI
// presence (the page's presence WebSocket), exactly as the browser window did.
//
// Its Windows-side files (host-ready, host.log, the WebView2 profile, the
// optional local app.ico) live in %LOCALAPPDATA%\ai-session-manager\ - or, when
// launch.ps1 passes the ONE fixed switch --dev-instance as args[1] (a clone
// launch on a non-default backend data dir: the dev flow beside the installed
// app; the installed launcher never passes it), in
// %LOCALAPPDATA%\ai-session-manager-dev\, so the two never share a WebView2
// browser process, profile, sentinel or log. The switch selects one of two
// fixed folder names; no path is ever taken from the command line or the
// environment. (The one path the host does hold - the launcher Restart runs,
// Q17 P2 - comes from the relaunch record launch.ps1 writes into that same
// folder, read once at startup; see AiSessionManagerHost-relaunch.cs.)
//
// Five things the host does for the page beyond showing it: it hands the
// keyboard back to the web content whenever the window is activated (WebView2
// runs the page in its own HWND tree, so an Alt-Tab away and back could leave
// the window active with nothing able to receive typing or pasting), it hands
// off-origin http/https window.open targets to the user's default browser
// instead of dropping them, it grants clipboard-read to the app's own origin
// so the page can offer a paste command, and it puts FILES on the Windows
// clipboard for the page through one origin-locked string message channel
// (AiSessionManagerHost-clipboard.cs), and on that same channel the page can
// ask it to run the launcher again after WSL went down - the Restart button
// (AiSessionManagerHost-relaunch.cs). Everything else stays denied and
// top-level navigation stays locked to the launch origin.
//
// A second, borderless window in the same process shows the peek mascot
// (Nocturne C1, .claude/plans/nocturne/PLAN-C1.md § The window): a topmost,
// never-activated, click-through overlay at the right edge of the app
// window's monitor. See AiSessionManagerHost-overlay.cs.
//
// One partial class HostApp in five files (Q6,
// .claude/plans/quality/PLAN-Q6.md; the fifth from Q17 P2), compiled together
// by launcher/build-host.ps1: this one (Main, the window, WebView, links),
// AiSessionManagerHost-clipboard.cs, AiSessionManagerHost-overlay.cs,
// AiSessionManagerHost-overlay-window.cs and AiSessionManagerHost-relaunch.cs.
//
// C# 5 only (compiled by the in-box Framework csc.exe, pre-Roslyn): no string
// interpolation, no expression-bodied members, no null-conditional operators.

using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// csc.exe stamps no TargetFrameworkAttribute of its own, and WITHOUT one the
// CLR runs this exe under the pre-4.6.2 quirks - including
// Switch.System.IO.UseLegacyPathHandling = true, where any path of 260+
// characters throws in Path.GetFullPath. Clipboard.SetFileDropList calls
// exactly that on every entry, so an everyday deep project path would turn a
// copy into "copy-files failed" although the host accepts 4096 characters.
// Declaring the target framework here (not in an .exe.config: the launcher
// ships four files and that stays true) opts into the 4.6.2+ defaults.
[assembly: System.Runtime.Versioning.TargetFramework(
    ".NETFramework,Version=v4.7.2", FrameworkDisplayName = ".NET Framework 4.7.2")]

namespace AiSessionManager
{
    internal static partial class HostApp
    {
        // Must be byte-identical to the System.AppUserModel.ID stamped on the
        // shortcut by make-shortcut.ps1. That match is the entire mechanism.
        private const string AppUserModelId = "AiSessionManager";

        // Returns an HRESULT; a valid string always yields S_OK. Declared with
        // an int return (not PreserveSig=false) so the call can never throw and
        // is safe as the very first statement in Main, before any window.
        [DllImport("shell32.dll")]
        private static extern int SetCurrentProcessExplicitAppUserModelID(
            [MarshalAs(UnmanagedType.LPWStr)] string AppID);

        // ExtractIconEx accepts UNC paths (the \\wsl.localhost install case),
        // where Icon.ExtractAssociatedIcon does not; both pull the exe's own
        // embedded RT_ICON.
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern int ExtractIconEx(
            string lpszFile, int nIconIndex,
            IntPtr[] phiconLarge, IntPtr[] phiconSmall, int nIcons);

        [DllImport("user32.dll")]
        private static extern bool DestroyIcon(IntPtr hIcon);

        // Both the BOOL (immersive dark mode) and the COLORREF attributes are
        // 4-byte values, so one `ref int` overload covers every call below.
        // Declared with an int return (not PreserveSig=false) so an unsupported
        // attribute on an older Windows returns a failing HRESULT instead of
        // throwing: dark chrome is cosmetic and must never break the window.
        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(
            IntPtr hwnd, int dwAttribute, ref int pvAttribute, int cbAttribute);

        // DWMWINDOWATTRIBUTE members. 20 is Windows 10 2004+ (build 19041);
        // on the 18985-19041 insider range the same flag lived at 19, which is
        // why both are tried. 34/35/36 are Windows 11 22000+ only — on Windows
        // 10 they fail harmlessly and the caption just stays light-with-dark-
        // mode, which is the documented ceiling there, not a bug to work around.
        private const int DwmwaUseImmersiveDarkMode = 20;
        private const int DwmwaUseImmersiveDarkModeLegacy = 19;
        private const int DwmwaBorderColor = 34;
        private const int DwmwaCaptionColor = 35;
        private const int DwmwaTextColor = 36;

        // Nocturne design tokens, written exactly as in web/src/styles/tokens.css
        // so the two stay diffable: --color-bg (caption), --color-neutral-200
        // (heading ink), --color-neutral-800 (the --shadow-sm edge).
        // ToColorRef converts.
        private const int TokenBgApp = 0x161826;
        private const int TokenTextHd = 0xE4E7F5;
        private const int TokenEdge = 0x3F424D;

        // The Windows-side folder under %LOCALAPPDATA% (see the file header):
        // the installed app's, or the second instance's when launch.ps1 passes
        // DevInstanceSwitch. All three must stay byte-equal to
        // $AiSmWindowsDataName / $AiSmWindowsDevDataName / $AiSmHostDevSwitch
        // in launcher/config-common.ps1: launch.ps1 waits for host-ready in the
        // folder IT computed (tests/release/host-instance.test.ts).
        private const string DataFolderName = "ai-session-manager";
        private const string DevDataFolderName = "ai-session-manager-dev";
        private const string DevInstanceSwitch = "--dev-instance";

        private static string _dataDir;
        private static string _readySentinel;
        private static string _logFile;
        private static bool _sentinelWritten;
        private static int _exitCode;
        // Exact launch origin (scheme + host + port), captured from args[0] at
        // startup. The navigation lock and the new-window handler compare against
        // this, not just the host, so a different scheme/port cannot escape.
        private static Uri _launchOrigin;
        // The window and its WebView2, captured in BuildForm so the activation
        // and navigation handlers can hand keyboard focus back to the page.
        private static Form _form;
        private static WebView2 _webView;
        // The first finished page load is timed once; the ones after it are
        // reloads.
        private static bool _firstPageTimed;

        [STAThread]
        private static int Main(string[] args)
        {
            // FIRST statement, before any window is created: bind this process
            // to the app's explicit AppUserModelID so the taskbar button groups
            // under the matching shortcut and shows app.ico.
            SetCurrentProcessExplicitAppUserModelID(AppUserModelId);

            // The folder is settled before anything is logged, so a refused
            // command line from a dev launch is logged in the dev folder too.
            bool devInstance = IsDevInstance(args);
            string localAppData = Environment.GetFolderPath(
                Environment.SpecialFolder.LocalApplicationData);
            _dataDir = Path.Combine(localAppData,
                devInstance ? DevDataFolderName : DataFolderName);
            _readySentinel = Path.Combine(_dataDir, "host-ready");
            _logFile = Path.Combine(_dataDir, "host.log");
            LogUnhandledExceptions();

            try
            {
                if (!Directory.Exists(_dataDir))
                {
                    Directory.CreateDirectory(_dataDir);
                }

                // args[0] is the fully-resolved URL from launch.ps1. Validate it
                // is http(s)://127.0.0.1|localhost:<port>/ ; anything else is a
                // caller bug, not something to guess around.
                if (args == null || args.Length < 1 || string.IsNullOrEmpty(args[0]))
                {
                    Log(Error, "no URL argument supplied (args[0] is required)");
                    return 2;
                }
                // After the URL, the one switch or nothing: an unknown word
                // there is a caller bug, and running anyway would put this
                // window in the installed app's folder and browser process.
                if (args.Length > 2 || (args.Length == 2 && !devInstance))
                {
                    Log(Error, "unexpected argument after the URL (only " + DevInstanceSwitch
                        + " is accepted)");
                    return 2;
                }

                Uri uri;
                if (!Uri.TryCreate(args[0], UriKind.Absolute, out uri))
                {
                    Log(Error, "URL argument is not an absolute URI.");
                    return 2;
                }
                if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps)
                {
                    Log(Error, "URL scheme not http/https.");
                    return 2;
                }
                if (!IsAllowedHost(uri.Host))
                {
                    Log(Error, "URL host not allowed (must be 127.0.0.1 or localhost).");
                    return 2;
                }

                // Capture the exact origin (scheme+host+port) the whole session
                // is locked to.
                _launchOrigin = uri;

                // What the Restart button will run: read now, while the record
                // is the one THIS window's launch wrote. Never fatal.
                LoadRelaunchRecord(devInstance);

                // Explicit, never the exe dir: keep the WebView2 profile out of
                // the (read-only WSL share) install location.
                string userDataFolder = Path.Combine(_dataDir, "webview2");
                if (!Directory.Exists(userDataFolder))
                {
                    Directory.CreateDirectory(userDataFolder);
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                using (Form form = BuildForm(userDataFolder, uri))
                {
                    Application.Run(form);
                }
                return _exitCode;
            }
            catch (Exception ex)
            {
                // Nothing escapes unlogged: WebView2 DLL load failures or any
                // other fatal init throw lands here.
                Log(Error, "fatal: " + ErrorText(ex) + ErrorPlace(ex));
                return 3;
            }
        }

        // args[1] is exactly the fixed switch: compared ordinally, never a
        // prefix, never case-folded, never carrying a value.
        private static bool IsDevInstance(string[] args)
        {
            return args != null && args.Length >= 2
                && string.Equals(args[1], DevInstanceSwitch, StringComparison.Ordinal);
        }

        private static bool IsAllowedHost(string host)
        {
            return string.Equals(host, "127.0.0.1", StringComparison.OrdinalIgnoreCase)
                || string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase);
        }

        private static Form BuildForm(string userDataFolder, Uri uri)
        {
            Form form = new Form();
            // Subscribed before anything can create the handle (adding the
            // WebView2 child can force it), so the event is never missed; it
            // fires again if WinForms ever recreates the handle.
            form.HandleCreated += Form_HandleCreated;
            form.Activated += Form_Activated;
            // The mascot overlay follows the app window's monitor, and goes
            // away with it (C1).
            form.LocationChanged += MainForm_MovedOrResized;
            form.SizeChanged += MainForm_MovedOrResized;
            form.FormClosed += MainForm_FormClosed;
            form.Shown += Form_Shown;
            form.Text = "AI Session Manager";
            form.Width = 1280;
            form.Height = 860;
            form.MinimumSize = new Size(640, 480);
            form.StartPosition = FormStartPosition.CenterScreen;

            // Window icon == the exe's OWN embedded icon == the verified app.ico
            // (csc /win32icon). One source of truth for the identity.
            Icon appIcon = LoadAppIcon();
            if (appIcon != null)
            {
                form.Icon = appIcon;
            }

            WebView2 webView = new WebView2();
            webView.Dock = DockStyle.Fill;

            CoreWebView2CreationProperties props = new CoreWebView2CreationProperties();
            props.UserDataFolder = userDataFolder;
            webView.CreationProperties = props;

            webView.CoreWebView2InitializationCompleted += WebView_InitCompleted;
            webView.NavigationStarting += WebView_NavigationStarting;
            webView.NavigationCompleted += WebView_NavigationCompleted;

            form.Controls.Add(webView);
            _form = form;
            _webView = webView;

            // Setting Source implicitly begins CoreWebView2 initialization using
            // the CreationProperties above (once the control has a window
            // handle), then navigates to the target URL.
            webView.Source = uri;
            return form;
        }

        private static void Form_HandleCreated(object sender, EventArgs e)
        {
            Form form = sender as Form;
            if (form != null)
            {
                ApplyDarkChrome(form.Handle);
            }
        }

        // The window's non-client area (caption bar + border) is drawn by DWM,
        // not by us and not by the page, so a maximized window showed the
        // default light Windows caption above the dark UI. These attributes
        // recolor it to the app's own tokens. Entirely cosmetic: every failure
        // path leaves a working, correctly-sized window.
        private static void ApplyDarkChrome(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero)
            {
                return;
            }
            try
            {
                // Dark mode first: it also darkens the system context menu and
                // is what Windows 10 can honour at all. Attribute 20 is the
                // current index; fall back to the legacy 19 only if 20 fails.
                int on = 1;
                int hr = DwmSetWindowAttribute(
                    hwnd, DwmwaUseImmersiveDarkMode, ref on, sizeof(int));
                if (hr != 0)
                {
                    DwmSetWindowAttribute(
                        hwnd, DwmwaUseImmersiveDarkModeLegacy, ref on, sizeof(int));
                }

                int caption = ToColorRef(TokenBgApp);
                DwmSetWindowAttribute(
                    hwnd, DwmwaCaptionColor, ref caption, sizeof(int));

                int text = ToColorRef(TokenTextHd);
                DwmSetWindowAttribute(
                    hwnd, DwmwaTextColor, ref text, sizeof(int));

                int border = ToColorRef(TokenEdge);
                DwmSetWindowAttribute(
                    hwnd, DwmwaBorderColor, ref border, sizeof(int));
            }
            catch (Exception ex)
            {
                // DllNotFound/EntryPointNotFound on an ancient Windows, or any
                // other surprise: log once and keep the light caption.
                Log(Warn, "dark window chrome could not be applied (" + ErrorText(ex) + "); non-fatal.");
            }
        }

        // 0xRRGGBB (how the CSS token is written) -> Win32 COLORREF 0x00BBGGRR.
        private static int ToColorRef(int rgb)
        {
            int r = (rgb >> 16) & 0xFF;
            int g = (rgb >> 8) & 0xFF;
            int b = rgb & 0xFF;
            return (b << 16) | (g << 8) | r;
        }

        private static Icon LoadAppIcon()
        {
            string exePath = Application.ExecutablePath;
            // 1) Documented primary: works for a local-drive install; throws on
            //    a UNC path (\\wsl.localhost), which is the normal install here.
            try
            {
                return Icon.ExtractAssociatedIcon(exePath);
            }
            catch (Exception ex)
            {
                Log(Warn, "ExtractAssociatedIcon failed (" + ErrorText(ex) + "); trying ExtractIconEx.");
            }
            // 2) ExtractIconEx handles UNC paths: same embedded RT_ICON, from
            //    the exe running off the WSL share.
            try
            {
                IntPtr[] large = new IntPtr[1];
                IntPtr[] small = new IntPtr[1];
                int n = ExtractIconEx(exePath, 0, large, small, 1);
                IntPtr handle = large[0] != IntPtr.Zero ? large[0] : small[0];
                if (handle != IntPtr.Zero)
                {
                    Icon icon = (Icon)Icon.FromHandle(handle).Clone();
                    if (large[0] != IntPtr.Zero) { DestroyIcon(large[0]); }
                    if (small[0] != IntPtr.Zero) { DestroyIcon(small[0]); }
                    return icon;
                }
            }
            catch (Exception ex)
            {
                Log(Warn, "ExtractIconEx failed (" + ErrorText(ex) + "); trying the local app.ico copy.");
            }
            // 3) Windows-local app.ico copy placed by make-shortcut.ps1 - in the
            //    installed instance's folder only; a dev instance never reads
            //    that folder and has 1) and 2), off its local staged copy.
            try
            {
                string ico = Path.Combine(_dataDir, "app.ico");
                if (File.Exists(ico))
                {
                    return new Icon(ico);
                }
            }
            catch (Exception ex)
            {
                Log(Warn, "local app.ico load failed (" + ErrorText(ex) + ").");
            }
            Log(Warn, "window icon could not be loaded from any source (non-fatal).");
            return null;
        }

        private static void WebView_InitCompleted(
            object sender, CoreWebView2InitializationCompletedEventArgs e)
        {
            if (e.IsSuccess)
            {
                LogTiming("WebView2 ready");
                // A window that is only half locked down never opens: exit as
                // below, and launch.ps1 goes on to the Edge window.
                WebView2 wv = sender as WebView2;
                if (wv != null && wv.CoreWebView2 != null)
                {
                    if (!LockDown(wv.CoreWebView2))
                    {
                        _exitCode = 3;
                        Application.Exit();
                        return;
                    }
                    ScheduleMascotOverlay();
                }
                return;
            }
            string detail = e.InitializationException == null
                ? "no exception detail"
                : ErrorText(e.InitializationException) + ErrorPlace(e.InitializationException);
            Log(Error, "WebView2 initialization failed: " + detail);
            // Non-zero exit so launch.ps1's Tier-1 probe detects the failure and
            // falls through to the Edge --app fallback. No ready-sentinel is
            // written on this path.
            _exitCode = 3;
            Application.Exit();
        }

        // Lock the host down: disable devtools (F12 / Ctrl+Shift+I) and browser
        // accelerator keys (reload, etc.); wire NewWindowRequested so
        // window.open/target=_blank/ctrl-click cannot spawn an uncontrolled
        // popup that escapes the origin lock, and PermissionRequested so every
        // permission the page asks for is answered by this host instead of by a
        // WebView2 prompt. The page -> host message channel is opened here too,
        // with its setting written explicitly WHERE IT IS READ: WebView2
        // defaults IsWebMessageEnabled to true, and a channel this host answers
        // must not depend on a default staying true. False when any of it threw.
        private static bool LockDown(CoreWebView2 core)
        {
            try
            {
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                core.Settings.IsWebMessageEnabled = true;
                // Hygiene: this host adds no host object to the page, so the
                // bridge that would expose one stays off explicitly.
                core.Settings.AreHostObjectsAllowed = false;
                core.NewWindowRequested += WebView_NewWindowRequested;
                core.PermissionRequested += WebView_PermissionRequested;
                core.WebMessageReceived += WebView_WebMessageReceived;
                core.ProcessFailed += WebView_ProcessFailed;
                return true;
            }
            catch (Exception ex)
            {
                Log(Error, "the window could not be locked down, so it closes: "
                    + ErrorText(ex) + ErrorPlace(ex));
                return false;
            }
        }

        private static void WebView_NavigationStarting(
            object sender, CoreWebView2NavigationStartingEventArgs e)
        {
            Uri navUri;
            if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out navUri)
                || !IsLaunchOrigin(navUri))
            {
                // Navigation lock: never leave the exact launch origin.
                e.Cancel = true;
                return;
            }
            // First navigation to the allowed origin == init succeeded and the
            // window is coming up: signal readiness to launch.ps1 exactly once.
            if (!_sentinelWritten)
            {
                WriteReadySentinel();
            }
        }

        // Keyboard focus on activation. WebView2 renders the page in its own
        // child HWND tree, so the window can become active again — after an
        // Alt-Tab, or after the user clicked a link that opened the system
        // browser and then came back by clicking only the title bar, never
        // inside the page — with nothing in the web content holding the
        // keyboard. Typing and pasting then go nowhere, which is exactly what
        // an OAuth "paste code here" prompt runs into.
        private static void Form_Activated(object sender, EventArgs e)
        {
            Form form = sender as Form;
            if (form == null || form.IsDisposed)
            {
                return;
            }
            try
            {
                // Deferred: while Activated runs, WinForms is still restoring
                // its own active control, and it would undo the focus change.
                form.BeginInvoke(new MethodInvoker(FocusWebView));
            }
            catch (Exception ex)
            {
                Log(Warn, "could not schedule a focus restore (" + ErrorText(ex) + "); non-fatal.");
            }
        }

        // A finished navigation means the page is there: give it the keyboard
        // without making the user click into it first.
        private static void WebView_NavigationCompleted(
            object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            if (e != null && !e.IsSuccess)
            {
                // The window now shows WebView2's own error page, or what it
                // showed before (OperationCanceled: the navigation lock, or a
                // newer navigation).
                Log(Warn, "page load failed: " + e.WebErrorStatus
                    + " (HTTP " + HttpStatusText(e) + ").");
                return;
            }
            if (!_firstPageTimed)
            {
                _firstPageTimed = true;
                LogTiming("first page loaded");
            }
            FocusWebView();
        }

        private static void FocusWebView()
        {
            try
            {
                Form form = _form;
                WebView2 wv = _webView;
                if (form == null || wv == null || form.IsDisposed || wv.IsDisposed)
                {
                    return;
                }
                if (!form.Visible || form.WindowState == FormWindowState.Minimized)
                {
                    return;
                }
                if (!wv.CanFocus)
                {
                    return;
                }
                // Clear the form's idea of its active control first. While it
                // still points at the WebView2 control, WinForms can treat the
                // Focus() below as a no-op, and the control's OnGotFocus - the
                // only hook that calls the WebView2 controller's
                // MoveFocus(CoreWebView2MoveFocusReason.Programmatic), which is
                // what actually puts the keyboard back into the page - never
                // runs. There is no public controller on the WinForms wrapper,
                // so this is the supported way to reach that call.
                form.ActiveControl = null;
                wv.Focus();
            }
            catch (Exception ex)
            {
                Log(Warn, "could not return keyboard focus to the page (" + ErrorText(ex) + "); non-fatal.");
            }
        }

        // Permissions. The page asks for clipboard read when the user pastes
        // with a keyboard command the browser does not handle itself
        // (navigator.clipboard.readText). Granted for the app's own origin -
        // the only origin that can ever be loaded here - and denied for
        // everything else, every other permission kind included. Handled is
        // always set, so WebView2 never shows a prompt of its own.
        private static void WebView_PermissionRequested(
            object sender, CoreWebView2PermissionRequestedEventArgs e)
        {
            if (e == null)
            {
                return;
            }
            Uri origin;
            bool isOurs = Uri.TryCreate(e.Uri, UriKind.Absolute, out origin)
                && IsLaunchOrigin(origin);
            if (isOurs && e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead)
            {
                e.State = CoreWebView2PermissionState.Allow;
            }
            else
            {
                e.State = CoreWebView2PermissionState.Deny;
            }
            e.Handled = true;
        }

        // True only for the exact launch origin: same scheme AND host AND port.
        // Host-only matching would let a different scheme/port on 127.0.0.1
        // through; this does not.
        private static bool IsLaunchOrigin(Uri candidate)
        {
            if (candidate == null || _launchOrigin == null)
            {
                return false;
            }
            return string.Equals(candidate.Scheme, _launchOrigin.Scheme,
                       StringComparison.OrdinalIgnoreCase)
                && string.Equals(candidate.Host, _launchOrigin.Host,
                       StringComparison.OrdinalIgnoreCase)
                && candidate.Port == _launchOrigin.Port;
        }

        private static void WebView_NewWindowRequested(
            object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            // Never let WebView2 open its own popup window: that popup is not
            // covered by the navigation lock and would escape the origin.
            e.Handled = true;
            // Defence in depth: only a real user gesture may leave this window.
            // WebView2 sets IsUserInitiated for a click / keyboard activation;
            // a scripted window.open on a timer, or one a compromised page runs
            // by itself, reports false and is dropped here before any scheme or
            // origin test runs. The page is our own, so this changes nothing a
            // user does - it removes the case where the page acts alone.
            if (!e.IsUserInitiated)
            {
                return;
            }
            Uri target;
            if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out target))
            {
                return;
            }
            // The one sanctioned exit from the origin lock, and a deliberately
            // narrow one. Only a user-initiated window.open / target=_blank /
            // ctrl-click from the app's own page can reach this line at all:
            // the navigation lock in WebView_NavigationStarting means no other
            // page ever runs in this window. Such a link leaves through the
            // user's default browser, in a separate process, instead of opening
            // a WebView2 popup that the lock does not cover. Top-level
            // navigation in this window stays locked to the launch origin -
            // nothing here changes that. Only the exact schemes http and https
            // are handed over, so a link can never shell-execute a file:,
            // ms-something: or any other custom-protocol target.
            //
            // A SAME-ORIGIN new-window request is dropped too, on purpose: this
            // handler used to Navigate() the existing window to it, which meant
            // a link printed by a CLI inside a terminal pane could replace the
            // running app with, say, an unauthenticated 401 page and leave the
            // user no way back (no address bar, no back button in this window).
            // Nothing in the app opens a same-origin new window, so there is
            // nothing to keep working.
            if (target.Scheme == Uri.UriSchemeHttp || target.Scheme == Uri.UriSchemeHttps)
            {
                if (IsLaunchOrigin(target))
                {
                    return;
                }
                OpenInDefaultBrowser(target);
                return;
            }
            // Anything else is dropped: no popup, no navigation, no shell.
        }

        private static void OpenInDefaultBrowser(Uri target)
        {
            // Logged without the URL itself: an external link can carry an OAuth
            // state or code in its query, and host.log is a plain file.
            Log("external link handed to the default browser: "
                + target.Scheme + "://" + target.Host);
            try
            {
                // The absolute, parsed URI (never the raw string from the page)
                // and UseShellExecute, which is what routes it to the user's
                // default browser rather than starting a process directly.
                ProcessStartInfo psi = new ProcessStartInfo(target.AbsoluteUri);
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch (Exception ex)
            {
                Log(Warn, "could not open the external link (" + ErrorText(ex) + "); non-fatal.");
            }
        }

        private static void WriteReadySentinel()
        {
            try
            {
                int pid = Process.GetCurrentProcess().Id;
                File.WriteAllText(_readySentinel,
                    pid.ToString(CultureInfo.InvariantCulture));
                _sentinelWritten = true;
            }
            catch (Exception ex)
            {
                Log(Warn, "could not write ready sentinel: " + ErrorText(ex));
            }
        }

        // --- What went wrong, and when (Q20) ----------------------------------
        //
        // host.log lines read like server.log's: UTC time with milliseconds,
        // [level], text. An exception is written as its class and HRESULT,
        // never its message: the message of a file error is the path, and a
        // URL here holds the app's port.
        private const string Info = "info";
        private const string Warn = "warn";
        private const string Error = "error";

        // One bad paint handler could throw on every frame; past this many the
        // log says so once and keeps what it already has.
        private const int MaxUiExceptionsLogged = 20;
        private static int _uiExceptions;

        // Called before any window exists: SetUnhandledExceptionMode refuses
        // afterwards. An exception in a UI event then comes to
        // UiThread_Exception instead of WinForms' own Continue/Quit dialog.
        private static void LogUnhandledExceptions()
        {
            try
            {
                AppDomain.CurrentDomain.UnhandledException += AppDomain_UnhandledException;
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
                Application.ThreadException += UiThread_Exception;
            }
            catch (Exception ex)
            {
                Log(Warn, "unhandled exceptions cannot be logged (" + ErrorText(ex) + "); non-fatal.");
            }
        }

        // The window SURVIVES an unhandled exception in one of its events.
        // Everything this host does around the page - focus, icon, clipboard,
        // mascots - is optional, while closing the window is not: the page's
        // connection goes with it, and the backend ends every session about
        // 30 s later. Before the ready sentinel nothing is there to save, and
        // a half-built window would only cost launch.ps1 its 8 s wait: exit, so
        // it goes on to the Edge window at once.
        private static void UiThread_Exception(
            object sender, System.Threading.ThreadExceptionEventArgs e)
        {
            LogUiException(e == null ? null : e.Exception);
            if (!_sentinelWritten && !_firstPageTimed)
            {
                _exitCode = 3;
                Application.Exit();
            }
        }

        // Any other thread: the runtime ends the process after this handler,
        // whatever it does. The line is all that can be saved.
        private static void AppDomain_UnhandledException(
            object sender, UnhandledExceptionEventArgs e)
        {
            Exception ex = e == null ? null : e.ExceptionObject as Exception;
            Log(Error, "unhandled exception outside the window's thread, the app window closes: "
                + ErrorText(ex) + ErrorPlace(ex));
        }

        private static void LogUiException(Exception ex)
        {
            _uiExceptions++;
            if (_uiExceptions <= MaxUiExceptionsLogged)
            {
                Log(Error, "unhandled exception in a window event: "
                    + ErrorText(ex) + ErrorPlace(ex));
            }
            else if (_uiExceptions == MaxUiExceptionsLogged + 1)
            {
                Log(Error, "unhandled exceptions in window events: no more of them are logged.");
            }
        }

        // One of the app window's WebView2 processes died or hangs. An error when
        // the page went with it (the browser or its renderer); WebView2 replaces
        // the others (GPU, utility) by itself. Only logged: a
        // reload by itself is not decided (Q20). The overlay has its own
        // handler (OverlayWebView_ProcessFailed).
        private static void WebView_ProcessFailed(
            object sender, CoreWebView2ProcessFailedEventArgs e)
        {
            string detail = "no detail";
            string level = Error;
            if (e != null)
            {
                detail = e.ProcessFailedKind.ToString();
                if (e.ProcessFailedKind != CoreWebView2ProcessFailedKind.BrowserProcessExited
                    && e.ProcessFailedKind != CoreWebView2ProcessFailedKind.RenderProcessExited
                    && e.ProcessFailedKind != CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
                {
                    level = Warn;
                }
                try
                {
                    // Newer than the event itself: an old runtime has no such
                    // properties and throws.
                    detail += ", " + e.Reason + ", exit code 0x"
                        + e.ExitCode.ToString("X8", CultureInfo.InvariantCulture);
                }
                catch (Exception)
                {
                    detail += ", no reason given";
                }
            }
            Log(level, "app window: WebView2 process failed (" + detail + ").");
        }

        private static string HttpStatusText(CoreWebView2NavigationCompletedEventArgs e)
        {
            try
            {
                return e.HttpStatusCode == 0
                    ? "no answer" : e.HttpStatusCode.ToString(CultureInfo.InvariantCulture);
            }
            catch (Exception)
            {
                // A runtime older than this property.
                return "unknown";
            }
        }

        private static void Form_Shown(object sender, EventArgs e)
        {
            LogTiming("window shown");
        }

        // Counted from the start of this process, which is where launch.ps1's
        // own "start the window" step starts too.
        private static void LogTiming(string what)
        {
            try
            {
                TimeSpan since = DateTime.UtcNow
                    - Process.GetCurrentProcess().StartTime.ToUniversalTime();
                Log("timing: " + what + " after "
                    + ((long)since.TotalMilliseconds).ToString(CultureInfo.InvariantCulture)
                    + " ms.");
            }
            catch (Exception ex)
            {
                Log(Warn, "timing: " + what + ", its time could not be read ("
                    + ErrorText(ex) + ").");
            }
        }

        // "TypeInitializationException 0x80131534 < DllNotFoundException
        // 0x80131524": the class and code of the exception and of what caused it.
        private static string ErrorText(Exception ex)
        {
            if (ex == null)
            {
                return "no exception detail";
            }
            string text = string.Empty;
            int depth = 0;
            for (Exception at = ex; at != null && depth < 4; at = at.InnerException)
            {
                text += (depth == 0 ? string.Empty : " < ") + at.GetType().Name + " 0x"
                    + at.HResult.ToString("X8", CultureInfo.InvariantCulture);
                depth++;
            }
            return text;
        }

        // " at Class.Method < Class.Method ...": the innermost frames, by name
        // only. Never Exception.StackTrace, whose text can hold file names.
        private static string ErrorPlace(Exception ex)
        {
            try
            {
                StackFrame[] frames = ex == null ? null : new StackTrace(ex, false).GetFrames();
                string place = string.Empty;
                for (int i = 0; frames != null && i < frames.Length && i < 6; i++)
                {
                    System.Reflection.MethodBase method = frames[i].GetMethod();
                    if (method != null)
                    {
                        place += (place.Length == 0 ? " at " : " < ")
                            + (method.DeclaringType == null ? "?" : method.DeclaringType.Name)
                            + "." + method.Name;
                    }
                }
                return place;
            }
            catch (Exception)
            {
                return string.Empty;
            }
        }

        private static void Log(string message)
        {
            Log(Info, message);
        }

        private static void Log(string level, string message)
        {
            try
            {
                if (_dataDir != null && !Directory.Exists(_dataDir))
                {
                    Directory.CreateDirectory(_dataDir);
                }
                // Cap the log so error-path logging can never grow unbounded:
                // if it is already over ~1 MB, truncate before appending.
                if (File.Exists(_logFile)
                    && new FileInfo(_logFile).Length > 1000000)
                {
                    File.WriteAllText(_logFile, string.Empty);
                }
                string stamp = DateTime.UtcNow.ToString(
                    "yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
                File.AppendAllText(_logFile, stamp + " [" + level + "] " + message + Environment.NewLine);
            }
            catch
            {
                // Logging must never throw further.
            }
        }
    }
}
