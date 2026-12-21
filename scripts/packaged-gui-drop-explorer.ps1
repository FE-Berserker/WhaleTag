# packaged-gui-drop-explorer.ps1 - one true mouse drag of a file out of
# Windows Explorer onto a point of another process's window (OLE drag and
# drop). Called by packaged-gui-drop-check.js --explorer; usable on its own:
#
#   powershell -File scripts/packaged-gui-drop-explorer.ps1 `
#     -Folder <dir> -File <name> -TargetX <px> -TargetY <px> -OwnerPid <pid>`
#     [-HoldMs 600] [-Screenshot <png>] [-NoClose]
#
# Everything is in PHYSICAL screen pixels. The owner window has to be visible
# and to own the target point before anything is pressed; otherwise the script
# exits 3 without moving the mouse. The last line on stdout is "DRAG " + one
# JSON object.
#
# Exit codes: 0 dropped; 3 a precondition failed (nothing was dropped);
#             4 no Explorer window appeared; 5 the file item was not found;
#             6 INPUT-BLOCKED - this session cannot inject mouse input (a
#               sandboxed agent, a locked or disconnected session), so a real
#               drag has to be run from an ordinary desktop terminal;
#             7 USER-ACTIVE - somebody kept using the mouse or keyboard for a
#               whole minute, so the drag was not started.
#
# The mouse is driven for about three seconds, and only once it has been
# untouched for three seconds. The one click the script makes outside the
# drag lands on the title bar of the owner window, where it does nothing.
param(
  [Parameter(Mandatory = $true)][string]$Folder,
  [Parameter(Mandatory = $true)][string]$File,
  [Parameter(Mandatory = $true)][int]$TargetX,
  [Parameter(Mandatory = $true)][int]$TargetY,
  [Parameter(Mandatory = $true)][int]$OwnerPid,
  [int]$HoldMs = 600,
  [string]$Screenshot,
  [switch]$NoClose
)

$ErrorActionPreference = 'Stop'
# The DRAG line is read as UTF-8 by the caller; a window title may hold any
# characters.
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class WhaleDropNative {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetThreadDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int ht, uint flags);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc proc, IntPtr l);
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("kernel32.dll")] public static extern uint GetTickCount();
  public const uint LEFTDOWN = 0x0002, LEFTUP = 0x0004;
  public const int VK_LBUTTON = 0x01;
  public static bool LeftButtonDown() { return (GetAsyncKeyState(VK_LBUTTON) & 0x8000) != 0; }
  public static POINT Cursor() { POINT p; GetCursorPos(out p); return p; }
  public static uint IdleMs() {
    LASTINPUTINFO info = new LASTINPUTINFO();
    info.cbSize = (uint)Marshal.SizeOf(info);
    GetLastInputInfo(ref info);
    return GetTickCount() - info.dwTime;
  }
  // handle, pid, title, rectangle and visibility of every top-level window
  // of the class, tab separated.
  public static List<string> Windows(string wantedClass) {
    var list = new List<string>();
    EnumWindows((h, l) => {
      var cls = new StringBuilder(256); GetClassName(h, cls, 256);
      if (cls.ToString() != wantedClass) return true;
      var title = new StringBuilder(512); GetWindowText(h, title, 512);
      uint pid; GetWindowThreadProcessId(h, out pid);
      RECT r; GetWindowRect(h, out r);
      list.Add(h.ToInt64() + "\t" + pid + "\t" + title + "\t" + r.Left + "," + r.Top + "," + r.Right + "," + r.Bottom + "\t" + (IsWindowVisible(h) ? "visible" : "hidden"));
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static uint PidAt(int x, int y) {
    POINT p; p.X = x; p.Y = y;
    IntPtr h = WindowFromPoint(p);
    if (h == IntPtr.Zero) return 0;
    uint pid; GetWindowThreadProcessId(GetAncestor(h, 2), out pid);
    return pid;
  }
}
'@

function Finish([int]$Code, [hashtable]$Result) {
  Write-Output ('DRAG ' + ($Result | ConvertTo-Json -Compress))
  exit $Code
}

# True once mouse and keyboard have been untouched for $IdleMs. Every input
# counts, the synthesized one included, so a test of our own costs a new wait.
function Wait-Idle([int]$IdleMs, [datetime]$Until) {
  while ([WhaleDropNative]::IdleMs() -lt $IdleMs) {
    if ((Get-Date) -gt $Until) { return $false }
    Start-Sleep -Milliseconds 250
  }
  return $true
}

# Physical pixels everywhere, whatever the monitor's scaling is.
try { [void][WhaleDropNative]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch {}
try { [void][WhaleDropNative]::SetThreadDpiAwarenessContext([IntPtr](-4)) } catch {}

$ownerPid = [uint32]$OwnerPid
$deadline = (Get-Date).AddSeconds(60)

# 1. The owner window: visible, restored, and owning the target point. The
#    caller keeps it always on top meanwhile, so that whatever else is in
#    front on the desktop cannot take the drop.
$ownerWindow = $null
foreach ($line in [WhaleDropNative]::Windows('Chrome_WidgetWin_1')) {
  $parts = $line.Split("`t")
  if ([int]$parts[1] -ne $ownerPid -or $parts[4] -ne 'visible') { continue }
  $left, $top, $right, $bottom = [int[]]$parts[3].Split(',')
  if ($TargetX -ge $left -and $TargetX -lt $right -and $TargetY -ge $top -and $TargetY -lt $bottom) {
    $ownerWindow = @{ handle = [IntPtr]([long]$parts[0]); left = $left; top = $top; right = $right; bottom = $bottom; title = $parts[2] }
    break
  }
}
if (-not $ownerWindow) {
  Finish 3 @{ ok = $false; error = "no visible top-level window of pid $ownerPid (class Chrome_WidgetWin_1) contains the point ($TargetX,$TargetY)"; windows = @([WhaleDropNative]::Windows('Chrome_WidgetWin_1') | Where-Object { $_.Split("`t")[1] -eq "$ownerPid" }) }
}
$ownerHandle = $ownerWindow.handle
if ([WhaleDropNative]::IsIconic($ownerHandle)) { Finish 3 @{ ok = $false; error = 'the owner window is minimized' } }
$pidAtTarget = [WhaleDropNative]::PidAt($TargetX, $TargetY)
if ($pidAtTarget -ne $ownerPid) { Finish 3 @{ ok = $false; error = "the target point ($TargetX,$TargetY) belongs to pid $pidAtTarget, not $ownerPid" } }

# 0. Can this session inject input at all? Find out with a one-pixel move and
#    a press that is released at once, before anything else is touched. Both
#    happen on the title bar of the owner window, where a click does nothing,
#    and only while nobody else is at the mouse: a cursor that will not stay
#    where it was put means somebody is moving it, not that input is blocked.
$safeX = [int](($ownerWindow.left + $ownerWindow.right) / 2)
$safeY = $ownerWindow.top + 12
$original = [WhaleDropNative]::Cursor()
$attempts = 0
$quietFailures = 0
$inputOk = $false
$inputError = ''
while (-not $inputOk) {
  if (-not (Wait-Idle 3000 $deadline)) {
    Finish 7 @{ ok = $false; error = 'USER-ACTIVE: mouse or keyboard in use for a whole minute; drag not started'; cursor = $original }
  }
  $attempts += 1
  $original = [WhaleDropNative]::Cursor()
  $inputError = ''
  $placed = [WhaleDropNative]::SetCursorPos($safeX, $safeY)
  Start-Sleep -Milliseconds 80
  $moved = [WhaleDropNative]::Cursor()
  [void][WhaleDropNative]::SetCursorPos($original.X, $original.Y)
  Start-Sleep -Milliseconds 60
  $back = [WhaleDropNative]::Cursor()
  if (-not $placed) { $inputError = 'SetCursorPos was refused in this session' }
  elseif ($moved.X -ne $safeX -or $moved.Y -ne $safeY) { $inputError = 'the cursor does not follow SetCursorPos while nobody is at the mouse' }
  else {
    [void][WhaleDropNative]::SetCursorPos($safeX, $safeY)
    Start-Sleep -Milliseconds 40
    [WhaleDropNative]::mouse_event([WhaleDropNative]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    $pressed = [WhaleDropNative]::LeftButtonDown()
    [WhaleDropNative]::mouse_event([WhaleDropNative]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
    if (-not $pressed) { $inputError = 'a synthesized button press does not register in this session' }
    [void][WhaleDropNative]::SetCursorPos($original.X, $original.Y)
  }
  if ($inputError -eq '') { $inputOk = $true }
  else {
    # Quiet: the cursor rests exactly where it was put back, so nobody else
    # has touched it and the failure is the session's, not theirs.
    if ($back.X -eq $original.X -and $back.Y -eq $original.Y) { $quietFailures += 1 }
    if ($quietFailures -ge 8 -or $inputError -like 'SetCursorPos was refused*') {
      Finish 6 @{ ok = $false; error = "INPUT-BLOCKED: $inputError; run the drag from an ordinary desktop terminal"; cursor = $original; attempts = $attempts }
    }
    $original = $back
  }
}
# The click may have landed on a window that was being moved aside: look again.
if ([WhaleDropNative]::IsIconic($ownerHandle)) { Finish 3 @{ ok = $false; error = 'the owner window is minimized' } }
$pidAtTarget = [WhaleDropNative]::PidAt($TargetX, $TargetY)
if ($pidAtTarget -ne $ownerPid) { Finish 3 @{ ok = $false; error = "the target point ($TargetX,$TargetY) belongs to pid $pidAtTarget, not $ownerPid" } }

# 2. An Explorer window on the folder, parked on the left of the screen and
#    raised above every ordinary window for the few seconds of the drag.
$leaf = Split-Path $Folder -Leaf
Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -ArgumentList ('"' + $Folder + '"')
$explorerLine = $null
$explorerDeadline = (Get-Date).AddSeconds(20)
while (-not $explorerLine -and (Get-Date) -lt $explorerDeadline) {
  Start-Sleep -Milliseconds 250
  $explorerLine = [WhaleDropNative]::Windows('CabinetWClass') | Where-Object { $_.Split("`t")[4] -eq 'visible' -and $_.Split("`t")[2] -like ('*' + $leaf + '*') } | Select-Object -First 1
}
if (-not $explorerLine) { Finish 4 @{ ok = $false; error = "no Explorer window titled *$leaf* appeared" } }
$explorerParts = $explorerLine.Split("`t")
$explorerHandle = [IntPtr]([long]$explorerParts[0])
$explorerPid = [int]$explorerParts[1]
# New windows of the shell may reuse a window that was just closed.
Start-Sleep -Milliseconds 900
[void][WhaleDropNative]::SetWindowPos($explorerHandle, [IntPtr](-1), 0, 0, 1000, 980, 0x0040)
Start-Sleep -Milliseconds 400

# 3. The file item, through UI Automation.
$root = [System.Windows.Automation.AutomationElement]::FromHandle($explorerHandle)
$item = $null
foreach ($type in @([System.Windows.Automation.ControlType]::ListItem, [System.Windows.Automation.ControlType]::DataItem, [System.Windows.Automation.ControlType]::Text)) {
  $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, $type)
  $found = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
  $item = $found | Where-Object { $_.Current.Name -eq $File -and -not $_.Current.BoundingRectangle.IsEmpty } | Select-Object -First 1
  if ($item) { break }
}
if (-not $item) {
  if (-not $NoClose) { [void][WhaleDropNative]::PostMessage($explorerHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
  Finish 5 @{ ok = $false; error = "UI Automation found no item named '$File' in the Explorer window" }
}
$bounds = $item.Current.BoundingRectangle
$sourceX = [int]($bounds.X + $bounds.Width / 2)
$sourceY = [int]($bounds.Y + $bounds.Height / 2)
$pidAtSource = [WhaleDropNative]::PidAt($sourceX, $sourceY)
if ($pidAtSource -ne $explorerPid) {
  if (-not $NoClose) { [void][WhaleDropNative]::PostMessage($explorerHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
  Finish 3 @{ ok = $false; error = "the source point ($sourceX,$sourceY) belongs to pid $pidAtSource, not Explorer ($explorerPid)" }
}

# 3b. Wait until nobody has touched mouse or keyboard for three seconds (the
#     self-test above was the last input so far): the drag moves the real
#     cursor, and a click from the other side of the desk would drop the file
#     somewhere else.
if (-not (Wait-Idle 3000 (Get-Date).AddSeconds(60))) {
  if (-not $NoClose) { [void][WhaleDropNative]::PostMessage($explorerHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
  Finish 7 @{ ok = $false; error = 'USER-ACTIVE: mouse or keyboard in use for a whole minute; drag not started' }
}
$original = [WhaleDropNative]::Cursor()

# 4. The drag: press, creep past the drag threshold, travel, hold, release.
$steps = 36
$hoverPid = 0
$buttonHeld = $false
$cancelled = $false
try {
  [void][WhaleDropNative]::SetCursorPos($sourceX, $sourceY)
  Start-Sleep -Milliseconds 220
  [WhaleDropNative]::mouse_event([WhaleDropNative]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 200
  $buttonHeld = [WhaleDropNative]::LeftButtonDown()
  for ($i = 1; $i -le $steps; $i++) {
    # Ease in: the first quarter of the travel stays close to the item so
    # Explorer sees a press-and-move, not a click.
    $t = $i / $steps
    $e = if ($t -lt 0.25) { 0.04 * ($t / 0.25) } else { 0.04 + 0.96 * (($t - 0.25) / 0.75) }
    $x = [int]($sourceX + ($TargetX - $sourceX) * $e)
    $y = [int]($sourceY + ($TargetY - $sourceY) * $e)
    [void][WhaleDropNative]::SetCursorPos($x, $y)
    Start-Sleep -Milliseconds 18
  }
  $hoverPid = [WhaleDropNative]::PidAt($TargetX, $TargetY)
  if ($hoverPid -ne $ownerPid) {
    # Something came to sit on the target point while we travelled. Go back
    # to where the drag began and let go there: that cancels the drag.
    $cancelled = $true
    for ($i = 1; $i -le 10; $i++) {
      $x = [int]($TargetX + ($sourceX - $TargetX) * ($i / 10))
      $y = [int]($TargetY + ($sourceY - $TargetY) * ($i / 10))
      [void][WhaleDropNative]::SetCursorPos($x, $y)
      Start-Sleep -Milliseconds 30
    }
  }
  if ($Screenshot) {
    try {
      Add-Type -AssemblyName System.Drawing
      Add-Type -AssemblyName System.Windows.Forms
      $all = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $bmp = New-Object System.Drawing.Bitmap($all.Width, $all.Height)
      $graphics = [System.Drawing.Graphics]::FromImage($bmp)
      $graphics.CopyFromScreen($all.Left, $all.Top, 0, 0, $all.Size)
      $graphics.Dispose()
      $bmp.Save($Screenshot, [System.Drawing.Imaging.ImageFormat]::Png)
      $bmp.Dispose()
    } catch { Write-Warning ("desktop screenshot skipped: " + $_.Exception.Message) }
  }
  Start-Sleep -Milliseconds $HoldMs
} finally {
  [WhaleDropNative]::mouse_event([WhaleDropNative]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 250
  [void][WhaleDropNative]::SetCursorPos($original.X, $original.Y)
}
if (-not $NoClose) { [void][WhaleDropNative]::PostMessage($explorerHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
if ($cancelled) {
  Finish 3 @{ ok = $false; error = "pid $hoverPid was sitting on the target point; the drag was let go over the source, nothing was dropped" }
}

Finish 0 @{
  ok = $true
  source = @{ x = $sourceX; y = $sourceY; w = [int]$bounds.Width; h = [int]$bounds.Height }
  target = @{ x = $TargetX; y = $TargetY }
  pidAtTargetBefore = $pidAtTarget
  pidAtTargetWhileHovering = $hoverPid
  buttonHeldAfterPress = $buttonHeld
  explorerTitle = $explorerParts[2]
  cursorRestored = @{ x = $original.X; y = $original.Y }
}
