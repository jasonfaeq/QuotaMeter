<#
.SYNOPSIS
    QuotaMeter Portrait AI Hub & Compact Dock - native Windows WPF desktop widget.
.DESCRIPTION
    Frameless, translucent Windows desktop gadget pinned behind windows on your
    portrait monitor. Supports two layouts:
      - hub     : Full-width Portrait AI Hub (horizontal quota cards + quick AI
                  launchers + 1-click prompt clipboard chips with Wrap Clipboard)
      - compact : Slim corner Compact Dock
    Polls `quotameter.js --json --all` asynchronously without console flashes,
    follows Windows Light/Dark mode automatically, respects `~/.quotameter-settings.json`,
    and stores launchers/prompts in `~/.quotameter-hub.json`.
#>

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Single-instance guard so relaunching never spawns duplicate docks.
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\QuotaMeterCompactDock", [ref]$createdNew)
if (-not $createdNew) {
	exit 0
}

Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Windows.Forms

# Win32 interop for tool-window hiding (no Alt-Tab/taskbar) and native desktop Z-order + theme hooks.
Add-Type -ReferencedAssemblies PresentationCore, WindowsBase -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Windows.Interop;

public static class QuotaDockNative {
	public const int GWL_EXSTYLE = -20;
	public const int WS_EX_TOOLWINDOW = 0x00000080;
	public const int WS_EX_APPWINDOW = 0x00040000;
	public const int WM_WINDOWPOSCHANGING = 0x0046;
	public const int WM_SETTINGCHANGE = 0x001A;
	public const uint SWP_NOSIZE = 0x0001;
	public const uint SWP_NOMOVE = 0x0002;
	public const uint SWP_NOACTIVATE = 0x0010;
	public static readonly IntPtr HWND_BOTTOM = new IntPtr(1);
	public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
	public static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);
	public static volatile bool PinDesktop = true;
	public static volatile bool ThemeDirty = false;

	[StructLayout(LayoutKind.Sequential)]
	public struct WINDOWPOS {
		public IntPtr hwnd;
		public IntPtr hwndInsertAfter;
		public int x;
		public int y;
		public int cx;
		public int cy;
		public uint flags;
	}

	[DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)]
	private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);

	[DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
	private static extern IntPtr SetWindowLongPtr64(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

	[DllImport("user32.dll", SetLastError = true)]
	public static extern bool SetWindowPos(
		IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags
	);

	public static void MakeToolWindow(IntPtr hwnd) {
		long style = GetWindowLongPtr64(hwnd, GWL_EXSTYLE).ToInt64();
		style = (style | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW;
		SetWindowLongPtr64(hwnd, GWL_EXSTYLE, new IntPtr(style));
	}

	public static void PinToBottom(IntPtr hwnd) {
		SetWindowPos(hwnd, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
	}

	public static void AttachDesktopHook(IntPtr hwnd) {
		HwndSource src = HwndSource.FromHwnd(hwnd);
		if (src != null) {
			src.AddHook(WndProc);
		}
	}

	private static IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled) {
		if (msg == WM_WINDOWPOSCHANGING && PinDesktop) {
			WINDOWPOS wp = (WINDOWPOS)Marshal.PtrToStructure(lParam, typeof(WINDOWPOS));
			wp.hwndInsertAfter = HWND_BOTTOM;
			Marshal.StructureToPtr(wp, lParam, false);
		} else if (msg == WM_SETTINGCHANGE && lParam != IntPtr.Zero) {
			string area = Marshal.PtrToStringUni(lParam);
			if (area == "ImmersiveColorSet") {
				ThemeDirty = true;
			}
		}
		return IntPtr.Zero;
	}
}
"@

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ScriptDir
$EntryScript = Join-Path $RepoRoot "quotameter.js"
$VbsLauncher = Join-Path $ScriptDir "start-dock.vbs"
$HomeDir = [Environment]::GetFolderPath("UserProfile")
$QmSettingsPath = Join-Path $HomeDir ".quotameter-settings.json"
$DockStatePath = Join-Path $HomeDir ".quotameter-dock.json"
$HubConfigPath = Join-Path $HomeDir ".quotameter-hub.json"
$RunRegPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$RunRegName = "QuotaMeterDock"

$NodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
$NodePath = if ($NodeCmd) { $NodeCmd.Source } else { "node.exe" }

# Pure ASCII helpers for Unicode punctuation (PowerShell 5.1 reads BOM-less .ps1 as ANSI).
$ChEllipsis = [string][char]0x2026
$ChMidDot   = [string][char]0x00B7
$ChCross    = [string][char]0x2715
$ChCheck    = [string][char]0x2713
$ChRefresh  = [string][char]0x21BB
$ChPencil   = [string][char]0x270E

# Mirror QuotaMeter's 6 curated dark themes.
$Themes = @{
	"night-owl" = @{
		panel = "#01111d"; card = "#071d2f"; pill = "#0d283f"; pillHover = "#163956"
		border = "#1d3b53"; track = "#143550"
		fg = "#d6deeb"; muted = "#89a4bb"; faint = "#5f7e97"
		good = "#c5e478"; warn = "#ecc48d"; bad = "#ef5350"; brand = "#ecc48d"; info = "#82aaff"
		accents = @{ codex = "#82aaff"; claude = "#f78c6c"; antigravity = "#7fdbca" }
	}
	"tokyo-night" = @{
		panel = "#16161e"; card = "#1d1f2d"; pill = "#24283b"; pillHover = "#2f354d"
		border = "#2f3549"; track = "#292e42"
		fg = "#c0caf5"; muted = "#9aa5ce"; faint = "#565f89"
		good = "#9ece6a"; warn = "#e0af68"; bad = "#f7768e"; brand = "#bb9af7"; info = "#7aa2f7"
		accents = @{ codex = "#7aa2f7"; claude = "#ff9e64"; antigravity = "#73daca" }
	}
	"catppuccin" = @{
		panel = "#181825"; card = "#1e1e2e"; pill = "#26263a"; pillHover = "#313244"
		border = "#313244"; track = "#313244"
		fg = "#cdd6f4"; muted = "#a6adc8"; faint = "#6c7086"
		good = "#a6e3a1"; warn = "#f9e2af"; bad = "#f38ba8"; brand = "#cba6f7"; info = "#89b4fa"
		accents = @{ codex = "#89b4fa"; claude = "#fab387"; antigravity = "#94e2d5" }
	}
	"rose-pine" = @{
		panel = "#14121d"; card = "#1c192a"; pill = "#26233a"; pillHover = "#332f4c"
		border = "#34304a"; track = "#2a273f"
		fg = "#e0def4"; muted = "#908caa"; faint = "#6e6a86"
		good = "#9ccfd8"; warn = "#f6c177"; bad = "#eb6f92"; brand = "#ebbcba"; info = "#c4a7e7"
		accents = @{ codex = "#c4a7e7"; claude = "#ebbcba"; antigravity = "#9ccfd8" }
	}
	"nord" = @{
		panel = "#1e222a"; card = "#252b36"; pill = "#2e3440"; pillHover = "#3b4252"
		border = "#3b4252"; track = "#343b49"
		fg = "#eceff4"; muted = "#b8c2d1"; faint = "#7b88a1"
		good = "#a3be8c"; warn = "#ebcb8b"; bad = "#bf616a"; brand = "#88c0d0"; info = "#88c0d0"
		accents = @{ codex = "#81a1c1"; claude = "#d08770"; antigravity = "#8fbcbb" }
	}
	"mono" = @{
		panel = "#090c10"; card = "#11161d"; pill = "#181f28"; pillHover = "#242d3a"
		border = "#262c36"; track = "#1f242c"
		fg = "#e6edf3"; muted = "#9198a1"; faint = "#656d76"
		good = "#d0d7de"; warn = "#d29922"; bad = "#f85149"; brand = "#ffffff"; info = "#c9d1d9"
		accents = @{ codex = "#c9d1d9"; claude = "#b1bac4"; antigravity = "#e6edf3" }
	}
}

# Catppuccin Latte light palette used when Windows is in Light mode (or Light override).
$LightTheme = @{
	panel = "#eff1f5"; card = "#f7f8fb"; pill = "#e6e9ef"; pillHover = "#dce0e8"
	border = "#bcc0cc"; track = "#ccd0da"
	fg = "#4c4f69"; muted = "#5c5f77"; faint = "#7c7f93"
	good = "#40a02b"; warn = "#df8e1d"; bad = "#d20f39"; brand = "#8839ef"; info = "#1e66f5"
	accents = @{ codex = "#1e66f5"; claude = "#fe640b"; antigravity = "#179299" }
}

function ConvertTo-Brush {
	param([string]$Hex, [byte]$Alpha = 255)
	$clean = $Hex.TrimStart('#')
	$r = [Convert]::ToByte($clean.Substring(0, 2), 16)
	$g = [Convert]::ToByte($clean.Substring(2, 2), 16)
	$b = [Convert]::ToByte($clean.Substring(4, 2), 16)
	$brush = New-Object System.Windows.Media.SolidColorBrush ([System.Windows.Media.Color]::FromArgb($Alpha, $r, $g, $b))
	$brush.Freeze()
	return $brush
}

function Read-JsonFile {
	param([string]$Path)
	if (-not (Test-Path $Path)) { return $null }
	try {
		return (Get-Content -Path $Path -Raw -Encoding UTF8 | ConvertFrom-Json)
	} catch {
		return $null
	}
}

function Test-WindowsLightMode {
	try {
		$reg = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize" -ErrorAction SilentlyContinue
		if ($null -ne $reg) {
			if ($null -ne $reg.PSObject.Properties["AppsUseLightTheme"]) {
				return ([int]$reg.AppsUseLightTheme -eq 1)
			}
			if ($null -ne $reg.PSObject.Properties["SystemUsesLightTheme"]) {
				return ([int]$reg.SystemUsesLightTheme -eq 1)
			}
		}
	} catch {}
	return $false
}

function Test-UseLightAppearance {
	if ($script:DockState.colorMode -eq "light") { return $true }
	if ($script:DockState.colorMode -eq "dark") { return $false }
	return (Test-WindowsLightMode)
}

function Get-QmSettings {
	$raw = Read-JsonFile $QmSettingsPath
	$hiddenAccounts = @()
	$hiddenProviders = @()
	$planOverrides = @{}
	if ($raw) {
		if ($raw.PSObject.Properties["hiddenAccounts"] -and $raw.hiddenAccounts) {
			$hiddenAccounts = @($raw.hiddenAccounts | ForEach-Object { ([string]$_).Trim().ToLower() })
		}
		if ($raw.PSObject.Properties["hiddenProviders"] -and $raw.hiddenProviders) {
			$hiddenProviders = @($raw.hiddenProviders | ForEach-Object { ([string]$_).Trim().ToLower() })
		}
		if ($raw.PSObject.Properties["planOverrides"] -and $raw.planOverrides) {
			foreach ($prop in $raw.planOverrides.PSObject.Properties) {
				$planOverrides[$prop.Name.Trim().ToLower()] = [string]$prop.Value
			}
		}
	}
	return @{
		theme           = if ($raw -and $raw.PSObject.Properties["theme"] -and $Themes.ContainsKey([string]$raw.theme)) { [string]$raw.theme } else { "catppuccin" }
		cardTitle       = if ($raw -and $raw.PSObject.Properties["cardTitle"]) { [string]$raw.cardTitle } else { "label" }
		percentMode     = if ($raw -and $raw.PSObject.Properties["percentMode"]) { [string]$raw.percentMode } else { "used" }
		sortBy          = if ($raw -and $raw.PSObject.Properties["sortBy"]) { [string]$raw.sortBy } else { "provider" }
		emailDisplay    = if ($raw -and $raw.PSObject.Properties["emailDisplay"]) { [string]$raw.emailDisplay } else { "masked" }
		hiddenAccounts  = $hiddenAccounts
		hiddenProviders = $hiddenProviders
		planOverrides   = $planOverrides
	}
}

function Get-DefaultHubConfig {
	return [ordered]@{
		launchers = @(
			[ordered]@{ label = "ChatGPT";   target = "https://chatgpt.com";          accent = "codex" },
			[ordered]@{ label = "Claude";    target = "https://claude.ai";            accent = "claude" },
			[ordered]@{ label = "Gemini";    target = "https://gemini.google.com";    accent = "antigravity" },
			[ordered]@{ label = "AI Studio"; target = "https://aistudio.google.com";  accent = "antigravity" },
			[ordered]@{ label = "GitHub";    target = "https://github.com";           accent = "brand" },
			[ordered]@{ label = "Terminal";  target = "wt.exe";                       accent = "info" }
		)
		prompts = @(
			[ordered]@{
				label = "Code Review"
				text  = "Review this for bugs, regressions, edge cases, and security or concurrency issues. Cite exact lines, rank findings by severity, and skip style nits."
			},
			[ordered]@{
				label = "Root Cause"
				text  = "Trace the exact root cause of this failure before suggesting edits. Quote the decisive error or line, explain why it happens, and propose the smallest complete fix."
			},
			[ordered]@{
				label = "Plan First"
				text  = "Do not edit files yet. Give a concise implementation plan: affected files, key design tradeoff, edge cases, and verification steps."
			},
			[ordered]@{
				label = "Refactor"
				text  = "Simplify this for clarity and maintainability with zero behavior change. Keep the diff minimal and avoid introducing new dependencies."
			},
			[ordered]@{
				label = "Tighten"
				text  = "Rewrite this to be shorter, sharper, and more direct. Cut fluff and filler while keeping every technical fact and the original voice."
			},
			[ordered]@{
				label = "Explain"
				text  = "Explain how this works in plain English: core mental model, data flow, and the 2-3 gotchas that actually bite people."
			}
		)
	}
}

function Get-HubConfig {
	if (-not (Test-Path $HubConfigPath)) {
		$defaults = Get-DefaultHubConfig
		try {
			$json = $defaults | ConvertTo-Json -Depth 5
			[System.IO.File]::WriteAllText($HubConfigPath, $json + "`n", [System.Text.UTF8Encoding]::new($false))
		} catch {}
		return $defaults
	}
	$raw = Read-JsonFile $HubConfigPath
	if (-not $raw) { return (Get-DefaultHubConfig) }
	$launchers = if ($raw.PSObject.Properties["launchers"] -and $raw.launchers) { @($raw.launchers) } else { @((Get-DefaultHubConfig).launchers) }
	$prompts   = if ($raw.PSObject.Properties["prompts"] -and $raw.prompts) { @($raw.prompts) } else { @((Get-DefaultHubConfig).prompts) }
	return @{ launchers = $launchers; prompts = $prompts }
}

function Get-DockState {
	$raw = Read-JsonFile $DockStatePath
	return @{
		layoutMode      = if ($raw -and $raw.PSObject.Properties["layoutMode"] -and $raw.layoutMode -in @("hub", "compact")) { [string]$raw.layoutMode } else { "hub" }
		hubLeft         = if ($raw -and $raw.PSObject.Properties["hubLeft"] -and $null -ne $raw.hubLeft) { [double]$raw.hubLeft } else { $null }
		hubTop          = if ($raw -and $raw.PSObject.Properties["hubTop"] -and $null -ne $raw.hubTop) { [double]$raw.hubTop } else { $null }
		left            = if ($raw -and $raw.PSObject.Properties["left"] -and $null -ne $raw.left) { [double]$raw.left } else { $null }
		top             = if ($raw -and $raw.PSObject.Properties["top"] -and $null -ne $raw.top) { [double]$raw.top } else { $null }
		pinMode         = if ($raw -and $raw.PSObject.Properties["pinMode"] -and $raw.pinMode -in @("desktop", "topmost")) { [string]$raw.pinMode } else { "desktop" }
		colorMode       = if ($raw -and $raw.PSObject.Properties["colorMode"] -and $raw.colorMode -in @("auto", "dark", "light")) { [string]$raw.colorMode } else { "auto" }
		scale           = if ($raw -and $raw.PSObject.Properties["scale"] -and [double]$raw.scale -ge 0.8 -and [double]$raw.scale -le 2.5) { [double]$raw.scale } else { 1.4 }
		opacity         = if ($raw -and $raw.PSObject.Properties["opacity"] -and [double]$raw.opacity -ge 0.4 -and [double]$raw.opacity -le 1.0) { [double]$raw.opacity } else { 0.88 }
		intervalSeconds = if ($raw -and $raw.PSObject.Properties["intervalSeconds"] -and [int]$raw.intervalSeconds -ge 15) { [int]$raw.intervalSeconds } else { 60 }
		wrapClipboard   = if ($raw -and $raw.PSObject.Properties["wrapClipboard"]) { [bool]$raw.wrapClipboard } else { $false }
		locked          = if ($raw -and $raw.PSObject.Properties["locked"]) { [bool]$raw.locked } else { $false }
	}
}

function Save-DockState {
	param([hashtable]$State)
	try {
		$json = ($State | ConvertTo-Json -Depth 3)
		[System.IO.File]::WriteAllText($DockStatePath, $json + "`n", [System.Text.UTF8Encoding]::new($false))
	} catch {}
}

function Test-AutoStartEnabled {
	try {
		$val = (Get-ItemProperty -Path $RunRegPath -Name $RunRegName -ErrorAction SilentlyContinue).$RunRegName
		return [bool]$val
	} catch {
		return $false
	}
}

function Set-AutoStart {
	param([bool]$Enabled)
	if ($Enabled) {
		$cmd = "wscript.exe `"$VbsLauncher`""
		Set-ItemProperty -Path $RunRegPath -Name $RunRegName -Value $cmd
	} else {
		Remove-ItemProperty -Path $RunRegPath -Name $RunRegName -ErrorAction SilentlyContinue
	}
}

function Format-Countdown {
	param([string]$Iso)
	if (-not $Iso) { return "" }
	try {
		$target = [DateTimeOffset]::Parse($Iso).ToLocalTime()
		$diff = $target - [DateTimeOffset]::Now
		if ($diff.TotalSeconds -le 0) { return "now" }
		if ($diff.TotalDays -ge 1) {
			return "{0}d {1}h" -f [int][Math]::Floor($diff.TotalDays), $diff.Hours
		}
		if ($diff.TotalHours -ge 1) {
			return "{0}h {1}m" -f [int][Math]::Floor($diff.TotalHours), $diff.Minutes
		}
		return "{0}m" -f [Math]::Max(1, [int][Math]::Ceiling($diff.TotalMinutes))
	} catch {
		return ""
	}
}

function Format-ResetClock {
	param([string]$Iso)
	if (-not $Iso) { return "" }
	try {
		$target = [DateTimeOffset]::Parse($Iso).ToLocalTime()
		$diff = $target - [DateTimeOffset]::Now
		if ($diff.TotalHours -ge 24) {
			return $target.ToString("MMM d")
		}
		return $target.ToString("ddd HH:mm")
	} catch {
		return ""
	}
}

function Get-PortraitScreen {
	$screens = [System.Windows.Forms.Screen]::AllScreens
	$portrait = $screens | Where-Object { $_.Bounds.Height -gt $_.Bounds.Width } | Select-Object -First 1
	if ($portrait) { return $portrait }
	return [System.Windows.Forms.Screen]::PrimaryScreen
}

function Get-WindowDpiScale {
	param([System.Windows.Window]$Win)
	$source = [System.Windows.PresentationSource]::FromVisual($Win)
	$sx = if ($source -and $source.CompositionTarget) { $source.CompositionTarget.TransformToDevice.M11 } else { 1.0 }
	$sy = if ($source -and $source.CompositionTarget) { $source.CompositionTarget.TransformToDevice.M22 } else { 1.0 }
	return @{ x = $sx; y = $sy }
}

function Get-HubTargetWidthDips {
	param([System.Windows.Window]$Win)
	$screen = Get-PortraitScreen
	$dpi = Get-WindowDpiScale $Win
	$availW = [double]$screen.WorkingArea.Width / $dpi.x
	# Nearly full-width across portrait screen (leaving ~36 DIP margin on each side).
	return [Math]::Max(760.0, [Math]::Min(1360.0, [Math]::Round($availW - 72.0)))
}

function Get-DefaultPositionDips {
	param([System.Windows.Window]$Win, [string]$Mode)
	$screen = Get-PortraitScreen
	$dpi = Get-WindowDpiScale $Win
	$work = $screen.WorkingArea
	if ($Mode -eq "hub") {
		$hubW = (Get-HubTargetWidthDips $Win) + 20.0
		$leftPhys = $work.Left + (($work.Width - ($hubW * $dpi.x)) / 2.0)
		return @{
			left = [Math]::Round($leftPhys / $dpi.x, 1)
			top  = [Math]::Round(($work.Top + 28.0) / $dpi.y, 1)
		}
	}
	$compactW = 280.0 * $script:DockState.scale
	return @{
		left = [Math]::Round(($work.Right - ($compactW * $dpi.x) - 24.0) / $dpi.x, 1)
		top  = [Math]::Round(($work.Top + 24.0) / $dpi.y, 1)
	}
}

function Open-HubConfigFile {
	Get-HubConfig | Out-Null
	try {
		$codeCmd = Get-Command code.cmd -ErrorAction SilentlyContinue
		if ($codeCmd) {
			$psi = New-Object System.Diagnostics.ProcessStartInfo
			$psi.FileName = $codeCmd.Source
			$psi.Arguments = "`"$HubConfigPath`""
			$psi.UseShellExecute = $false
			$psi.CreateNoWindow = $true
			[System.Diagnostics.Process]::Start($psi) | Out-Null
		} else {
			Start-Process notepad.exe -ArgumentList "`"$HubConfigPath`""
		}
	} catch {}
}

function Invoke-LauncherTarget {
	param([string]$Target)
	if (-not $Target) { return }
	try {
		if ($Target -eq "wt.exe") {
			$wt = Get-Command wt.exe -ErrorAction SilentlyContinue
			if ($wt) {
				Start-Process $wt.Source -ArgumentList "-d `"$HomeDir`""
				return
			}
			Start-Process powershell.exe -WorkingDirectory $HomeDir
			return
		}
		Start-Process $Target
	} catch {
		Show-Toast "Launch failed" $true
	}
}

# Build the WPF Window in XAML.
[xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="QuotaMeter Dock"
        SizeToContent="WidthAndHeight"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        ShowInTaskbar="False"
        ResizeMode="NoResize"
        SnapsToDevicePixels="True"
        UseLayoutRounding="True">
    <Border x:Name="OuterShell"
            Width="1360"
            Margin="10"
            CornerRadius="16"
            BorderThickness="1">
        <Border.LayoutTransform>
            <ScaleTransform x:Name="DockScale" ScaleX="1" ScaleY="1"/>
        </Border.LayoutTransform>
        <Border.Effect>
            <DropShadowEffect x:Name="OuterShadow" BlurRadius="22" ShadowDepth="5" Opacity="0.35" Color="#000000"/>
        </Border.Effect>
        <StackPanel>
            <!-- Top header bar -->
            <Border x:Name="HeaderBar"
                    Padding="16,11,16,10"
                    BorderThickness="0,0,0,1"
                    Background="Transparent">
                <Grid>
                    <Grid.ColumnDefinitions>
                        <ColumnDefinition Width="Auto"/>
                        <ColumnDefinition Width="*"/>
                        <ColumnDefinition Width="Auto"/>
                    </Grid.ColumnDefinitions>

                    <!-- Left wordmark -->
                    <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
                        <StackPanel Orientation="Horizontal" VerticalAlignment="Bottom" Margin="0,0,8,2">
                            <Border x:Name="LogoBar1" Width="3.5" Height="5"  CornerRadius="1.2" VerticalAlignment="Bottom" Margin="0,0,1.8,0"/>
                            <Border x:Name="LogoBar2" Width="3.5" Height="8"  CornerRadius="1.2" VerticalAlignment="Bottom" Margin="0,0,1.8,0"/>
                            <Border x:Name="LogoBar3" Width="3.5" Height="11" CornerRadius="1.2" VerticalAlignment="Bottom" Margin="0,0,1.8,0"/>
                            <Border x:Name="LogoBar4" Width="3.5" Height="14" CornerRadius="1.2" VerticalAlignment="Bottom"/>
                        </StackPanel>
                        <TextBlock x:Name="WordmarkQuota" Text="quota" FontFamily="Segoe UI Semibold" FontSize="14.5" VerticalAlignment="Center"/>
                        <TextBlock x:Name="WordmarkMeter" Text="meter" FontFamily="Segoe UI Bold" FontSize="14.5" VerticalAlignment="Center"/>
                        <Border x:Name="HubBadge" CornerRadius="6" Padding="7,2,7,2" Margin="10,0,0,0" VerticalAlignment="Center">
                            <TextBlock x:Name="HubBadgeText" Text="AI HUB" FontFamily="Segoe UI Semibold" FontSize="10.5"/>
                        </Border>
                    </StackPanel>

                    <!-- Center live summary / toast -->
                    <StackPanel x:Name="CenterStatus" Grid.Column="1" Orientation="Horizontal" HorizontalAlignment="Center" VerticalAlignment="Center" Margin="14,0,14,0">
                        <TextBlock x:Name="ToastText" Text="" FontFamily="Segoe UI Semibold" FontSize="12.5" VerticalAlignment="Center" Visibility="Collapsed"/>
                        <StackPanel x:Name="SummaryPills" Orientation="Horizontal" VerticalAlignment="Center"/>
                    </StackPanel>

                    <!-- Right controls -->
                    <StackPanel Grid.Column="2" Orientation="Horizontal" VerticalAlignment="Center">
                        <Ellipse x:Name="StatusDot" Width="7" Height="7" VerticalAlignment="Center" Margin="0,1,6,0"/>
                        <TextBlock x:Name="StatusText" Text="..." FontFamily="Consolas" FontSize="12" VerticalAlignment="Center"/>
                        <Border x:Name="BtnRefresh" CornerRadius="6" Padding="7,3,7,3" Margin="10,0,0,0" Cursor="Hand" VerticalAlignment="Center">
                            <TextBlock x:Name="BtnRefreshText" Text="R" FontFamily="Segoe UI Semibold" FontSize="12"/>
                        </Border>
                        <Border x:Name="BtnEdit" CornerRadius="6" Padding="7,3,7,3" Margin="6,0,0,0" Cursor="Hand" VerticalAlignment="Center">
                            <TextBlock x:Name="BtnEditText" Text="E" FontFamily="Segoe UI Semibold" FontSize="12"/>
                        </Border>
                    </StackPanel>
                </Grid>
            </Border>

            <!-- Dynamic quota cards (horizontal 3-col in hub mode, vertical stack in compact mode) -->
            <Border x:Name="QuotasHost"/>

            <!-- Hub action rail (Launchers + 1-Click Prompt Chips) -->
            <Border x:Name="ActionRail" BorderThickness="0,1,0,0" Padding="16,12,16,14" Visibility="Visible">
                <Grid>
                    <Grid.ColumnDefinitions>
                        <ColumnDefinition Width="Auto"/>
                        <ColumnDefinition Width="20"/>
                        <ColumnDefinition Width="*"/>
                    </Grid.ColumnDefinitions>

                    <!-- Left: Quick Launchers -->
                    <StackPanel Grid.Column="0">
                        <TextBlock x:Name="LaunchHeading" Text="LAUNCH" FontFamily="Segoe UI Semibold" FontSize="11" Margin="2,0,0,8"/>
                        <WrapPanel x:Name="LaunchersPanel" Orientation="Horizontal" MaxWidth="620"/>
                    </StackPanel>

                    <!-- Vertical hairline divider -->
                    <Border x:Name="ActionDivider" Grid.Column="1" Width="1" HorizontalAlignment="Center" Margin="0,2,0,2"/>

                    <!-- Right: 1-Click Prompts + Wrap Clipboard toggle -->
                    <StackPanel Grid.Column="2">
                        <Grid Margin="2,0,0,8">
                            <Grid.ColumnDefinitions>
                                <ColumnDefinition Width="*"/>
                                <ColumnDefinition Width="Auto"/>
                            </Grid.ColumnDefinitions>
                            <TextBlock x:Name="PromptsHeading" Text="PROMPTS  (CLICK TO COPY)" FontFamily="Segoe UI Semibold" FontSize="11" VerticalAlignment="Center"/>
                            <Border x:Name="WrapToggle" Grid.Column="1" CornerRadius="10" Padding="9,2,9,2" BorderThickness="1" Cursor="Hand" VerticalAlignment="Center">
                                <TextBlock x:Name="WrapToggleText" Text="Wrap Clipboard: OFF" FontFamily="Segoe UI Semibold" FontSize="11"/>
                            </Border>
                        </Grid>
                        <WrapPanel x:Name="PromptsPanel" Orientation="Horizontal"/>
                    </StackPanel>
                </Grid>
            </Border>
        </StackPanel>
    </Border>
</Window>
"@

$reader = New-Object System.Xml.XmlNodeReader $xaml
$window = [Windows.Markup.XamlReader]::Load($reader)

$OuterShell     = $window.FindName("OuterShell")
$OuterShadow    = $window.FindName("OuterShadow")
$DockScale      = $window.FindName("DockScale")
$HeaderBar      = $window.FindName("HeaderBar")
$LogoBar1       = $window.FindName("LogoBar1")
$LogoBar2       = $window.FindName("LogoBar2")
$LogoBar3       = $window.FindName("LogoBar3")
$LogoBar4       = $window.FindName("LogoBar4")
$WordmarkQuota  = $window.FindName("WordmarkQuota")
$WordmarkMeter  = $window.FindName("WordmarkMeter")
$HubBadge       = $window.FindName("HubBadge")
$HubBadgeText   = $window.FindName("HubBadgeText")
$CenterStatus   = $window.FindName("CenterStatus")
$ToastText      = $window.FindName("ToastText")
$SummaryPills   = $window.FindName("SummaryPills")
$StatusDot      = $window.FindName("StatusDot")
$StatusText     = $window.FindName("StatusText")
$BtnRefresh     = $window.FindName("BtnRefresh")
$BtnRefreshText = $window.FindName("BtnRefreshText")
$BtnEdit        = $window.FindName("BtnEdit")
$BtnEditText    = $window.FindName("BtnEditText")
$QuotasHost     = $window.FindName("QuotasHost")
$ActionRail     = $window.FindName("ActionRail")
$LaunchHeading  = $window.FindName("LaunchHeading")
$LaunchersPanel = $window.FindName("LaunchersPanel")
$ActionDivider  = $window.FindName("ActionDivider")
$PromptsHeading = $window.FindName("PromptsHeading")
$WrapToggle     = $window.FindName("WrapToggle")
$WrapToggleText = $window.FindName("WrapToggleText")
$PromptsPanel   = $window.FindName("PromptsPanel")

$BtnRefreshText.Text = $ChRefresh
$BtnRefresh.ToolTip = "Refresh quotas now"
$BtnEditText.Text = "$ChPencil Edit"
$BtnEdit.ToolTip = "Edit launchers & prompts (~/.quotameter-hub.json)"

$script:DockState = Get-DockState
$script:QmSettings = Get-QmSettings
$script:HubConfig = Get-HubConfig
$script:LastSnapshot = $null
$script:LastUpdated = $null
$script:LastError = $null
$script:IsFetching = $false
$script:Hwnd = [IntPtr]::Zero
$script:ActiveProcess = $null
$script:CurrentTheme = $LightTheme

# Toast notification timer.
$script:ToastTimer = New-Object System.Windows.Threading.DispatcherTimer
$script:ToastTimer.Interval = [TimeSpan]::FromMilliseconds(1800)
$script:ToastTimer.Add_Tick({
	$script:ToastTimer.Stop()
	$ToastText.Visibility = "Collapsed"
	$SummaryPills.Visibility = "Visible"
})

function Show-Toast {
	param([string]$Message, [bool]$IsError = $false)
	$theme = $script:CurrentTheme
	$ToastText.Text = $Message
	$ToastText.Foreground = ConvertTo-Brush $(if ($IsError) { $theme.bad } else { $theme.good })
	$SummaryPills.Visibility = "Collapsed"
	$ToastText.Visibility = "Visible"
	$script:ToastTimer.Stop()
	$script:ToastTimer.Start()
}

function Apply-PinMode {
	if ($script:Hwnd -eq [IntPtr]::Zero) { return }
	[QuotaDockNative]::PinDesktop = ($script:DockState.pinMode -eq "desktop")
	if ($script:DockState.pinMode -eq "topmost") {
		$window.Topmost = $true
		[QuotaDockNative]::SetWindowPos($script:Hwnd, [QuotaDockNative]::HWND_TOPMOST, 0, 0, 0, 0,
			[QuotaDockNative]::SWP_NOMOVE -bor [QuotaDockNative]::SWP_NOSIZE -bor [QuotaDockNative]::SWP_NOACTIVATE) | Out-Null
	} else {
		$window.Topmost = $false
		[QuotaDockNative]::SetWindowPos($script:Hwnd, [QuotaDockNative]::HWND_NOTOPMOST, 0, 0, 0, 0,
			[QuotaDockNative]::SWP_NOMOVE -bor [QuotaDockNative]::SWP_NOSIZE -bor [QuotaDockNative]::SWP_NOACTIVATE) | Out-Null
		[QuotaDockNative]::PinToBottom($script:Hwnd)
	}
}

function Apply-LayoutGeometry {
	$isHub = ($script:DockState.layoutMode -eq "hub")
	if ($isHub) {
		$OuterShell.Width = Get-HubTargetWidthDips $window
		$OuterShell.CornerRadius = New-Object System.Windows.CornerRadius(16)
		$DockScale.ScaleX = 1.0
		$DockScale.ScaleY = 1.0
		$HeaderBar.Padding = New-Object System.Windows.Thickness(16, 11, 16, 10)
		$HubBadge.Visibility = "Visible"
		$CenterStatus.Visibility = "Visible"
		$BtnRefresh.Visibility = "Visible"
		$BtnEdit.Visibility = "Visible"
		$ActionRail.Visibility = "Visible"
	} else {
		$OuterShell.Width = 260.0
		$OuterShell.CornerRadius = New-Object System.Windows.CornerRadius(14)
		$DockScale.ScaleX = $script:DockState.scale
		$DockScale.ScaleY = $script:DockState.scale
		$HeaderBar.Padding = New-Object System.Windows.Thickness(13, 9, 13, 8)
		$HubBadge.Visibility = "Collapsed"
		$CenterStatus.Visibility = "Collapsed"
		$BtnRefresh.Visibility = "Collapsed"
		$BtnEdit.Visibility = "Collapsed"
		$ActionRail.Visibility = "Collapsed"
	}
}

function Apply-SavedPosition {
	$mode = $script:DockState.layoutMode
	if ($mode -eq "hub") {
		if ($null -ne $script:DockState.hubLeft -and $null -ne $script:DockState.hubTop) {
			$window.Left = $script:DockState.hubLeft
			$window.Top  = $script:DockState.hubTop
			return
		}
		$pos = Get-DefaultPositionDips $window "hub"
		$window.Left = $pos.left
		$window.Top  = $pos.top
		$script:DockState.hubLeft = $pos.left
		$script:DockState.hubTop  = $pos.top
		Save-DockState $script:DockState
	} else {
		if ($null -ne $script:DockState.left -and $null -ne $script:DockState.top) {
			$window.Left = $script:DockState.left
			$window.Top  = $script:DockState.top
			return
		}
		$pos = Get-DefaultPositionDips $window "compact"
		$window.Left = $pos.left
		$window.Top  = $pos.top
		$script:DockState.left = $pos.left
		$script:DockState.top  = $pos.top
		Save-DockState $script:DockState
	}
}

function Apply-PillHover {
	param(
		[System.Windows.Controls.Border]$Pill,
		[System.Windows.Media.Brush]$NormalBg,
		[System.Windows.Media.Brush]$HoverBg
	)
	$Pill.Background = $NormalBg
	$Pill.Add_MouseEnter({ param($s, $e) $s.Background = $s.Resources["HoverBg"] })
	$Pill.Add_MouseLeave({ param($s, $e) $s.Background = $s.Resources["NormalBg"] })
	$Pill.Resources["NormalBg"] = $NormalBg
	$Pill.Resources["HoverBg"] = $HoverBg
}

function Apply-ThemeChrome {
	$isLight = Test-UseLightAppearance
	$theme = if ($isLight) { $LightTheme } else { $Themes[$script:QmSettings.theme] }
	if (-not $theme) { $theme = $Themes["catppuccin"] }
	$script:CurrentTheme = $theme

	Apply-LayoutGeometry

	$bgAlpha = [byte][Math]::Round([Math]::Max(0.4, [Math]::Min(1.0, $script:DockState.opacity)) * 255)
	$OuterShell.Background = ConvertTo-Brush $theme.panel $bgAlpha
	$OuterShell.BorderBrush = ConvertTo-Brush $theme.border $(if ($isLight) { 210 } else { 215 })
	if ($OuterShadow) { $OuterShadow.Opacity = if ($isLight) { 0.16 } else { 0.42 } }
	$HeaderBar.BorderBrush = ConvertTo-Brush $theme.border $(if ($isLight) { 145 } else { 150 })
	$ActionRail.BorderBrush = ConvertTo-Brush $theme.border $(if ($isLight) { 145 } else { 150 })
	$ActionDivider.Background = ConvertTo-Brush $theme.border $(if ($isLight) { 140 } else { 140 })

	$LogoBar1.Background = ConvertTo-Brush $theme.faint
	$LogoBar2.Background = ConvertTo-Brush $theme.muted
	$LogoBar3.Background = ConvertTo-Brush $theme.warn
	$LogoBar4.Background = ConvertTo-Brush $theme.brand
	$WordmarkQuota.Foreground = ConvertTo-Brush $theme.fg
	$WordmarkMeter.Foreground = ConvertTo-Brush $theme.brand

	$HubBadge.Background = ConvertTo-Brush $theme.pill 230
	$HubBadgeText.Foreground = ConvertTo-Brush $theme.brand

	$StatusText.Foreground = ConvertTo-Brush $theme.muted
	if ($script:IsFetching) {
		$StatusDot.Fill = ConvertTo-Brush $theme.info
	} elseif ($script:LastError) {
		$StatusDot.Fill = ConvertTo-Brush $theme.bad
	} else {
		$StatusDot.Fill = ConvertTo-Brush $theme.good
	}

	$pillBg = ConvertTo-Brush $theme.pill 230
	$pillHover = ConvertTo-Brush $theme.pillHover 245
	$BtnRefresh.Background = $pillBg
	$BtnRefresh.Resources["NormalBg"] = $pillBg
	$BtnRefresh.Resources["HoverBg"] = $pillHover
	$BtnRefreshText.Foreground = ConvertTo-Brush $theme.muted
	$BtnEdit.Background = $pillBg
	$BtnEdit.Resources["NormalBg"] = $pillBg
	$BtnEdit.Resources["HoverBg"] = $pillHover
	$BtnEditText.Foreground = ConvertTo-Brush $theme.muted

	$LaunchHeading.Foreground = ConvertTo-Brush $theme.faint
	$PromptsHeading.Foreground = ConvertTo-Brush $theme.faint

	if ($script:DockState.wrapClipboard) {
		$WrapToggle.Background = ConvertTo-Brush $theme.brand 42
		$WrapToggle.BorderBrush = ConvertTo-Brush $theme.brand 190
		$WrapToggleText.Foreground = ConvertTo-Brush $theme.brand
		$WrapToggleText.Text = "Wrap Clipboard: ON"
	} else {
		$WrapToggle.Background = ConvertTo-Brush $theme.pill 200
		$WrapToggle.BorderBrush = ConvertTo-Brush $theme.border 170
		$WrapToggleText.Foreground = ConvertTo-Brush $theme.muted
		$WrapToggleText.Text = "Wrap Clipboard: OFF"
	}
	$WrapToggle.ToolTip = "When ON (or Shift+Click), wraps your current clipboard text inside the prompt"

	return $theme
}

function Render-ActionRail {
	param([hashtable]$Theme)
	$LaunchersPanel.Children.Clear()
	$PromptsPanel.Children.Clear()

	$pillBg     = ConvertTo-Brush $Theme.pill 235
	$pillHover  = ConvertTo-Brush $Theme.pillHover 250
	$pillBorder = ConvertTo-Brush $Theme.border 160
	$fgBrush    = ConvertTo-Brush $Theme.fg

	foreach ($item in @($script:HubConfig.launchers)) {
		$label = [string]$item.label
		$target = [string]$item.target
		$accentKey = if ($item.PSObject.Properties["accent"] -and $item.accent) { [string]$item.accent } else { "info" }
		$dotHex = if ($Theme.accents.ContainsKey($accentKey)) { $Theme.accents[$accentKey] } elseif ($Theme.ContainsKey($accentKey)) { $Theme[$accentKey] } else { $Theme.info }

		$pill = New-Object System.Windows.Controls.Border
		$pill.CornerRadius = New-Object System.Windows.CornerRadius(9)
		$pill.Padding = New-Object System.Windows.Thickness(12, 6, 13, 6)
		$pill.Margin = New-Object System.Windows.Thickness(0, 0, 8, 6)
		$pill.BorderThickness = New-Object System.Windows.Thickness(1)
		$pill.BorderBrush = $pillBorder
		$pill.Cursor = [System.Windows.Input.Cursors]::Hand
		$pill.Tag = $target
		$pill.ToolTip = "Open $label ($target)"
		Apply-PillHover $pill $pillBg $pillHover

		$sp = New-Object System.Windows.Controls.StackPanel
		$sp.Orientation = "Horizontal"
		$sp.VerticalAlignment = "Center"

		$dot = New-Object System.Windows.Shapes.Ellipse
		$dot.Width = 7
		$dot.Height = 7
		$dot.Fill = ConvertTo-Brush $dotHex
		$dot.VerticalAlignment = "Center"
		$dot.Margin = New-Object System.Windows.Thickness(0, 1, 7, 0)
		$sp.Children.Add($dot) | Out-Null

		$tb = New-Object System.Windows.Controls.TextBlock
		$tb.Text = $label
		$tb.Foreground = $fgBrush
		$tb.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI Semibold"
		$tb.FontSize = 12.5
		$tb.VerticalAlignment = "Center"
		$sp.Children.Add($tb) | Out-Null

		$pill.Child = $sp
		$pill.Add_MouseLeftButtonUp({
			param($sender, $e)
			$e.Handled = $true
			Invoke-LauncherTarget ([string]$sender.Tag)
		})
		$LaunchersPanel.Children.Add($pill) | Out-Null
	}

	foreach ($prompt in @($script:HubConfig.prompts)) {
		$label = [string]$prompt.label
		$text = [string]$prompt.text

		$pill = New-Object System.Windows.Controls.Border
		$pill.CornerRadius = New-Object System.Windows.CornerRadius(9)
		$pill.Padding = New-Object System.Windows.Thickness(12, 6, 12, 6)
		$pill.Margin = New-Object System.Windows.Thickness(0, 0, 8, 6)
		$pill.BorderThickness = New-Object System.Windows.Thickness(1)
		$pill.BorderBrush = $pillBorder
		$pill.Cursor = [System.Windows.Input.Cursors]::Hand
		$pill.Tag = @{ label = $label; text = $text }
		$pill.ToolTip = "$text`n`nClick to copy  $ChMidDot  Shift+Click to wrap current clipboard"
		Apply-PillHover $pill $pillBg $pillHover

		$tb = New-Object System.Windows.Controls.TextBlock
		$tb.Text = $label
		$tb.Foreground = $fgBrush
		$tb.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI Semibold"
		$tb.FontSize = 12.5
		$tb.VerticalAlignment = "Center"
		$pill.Child = $tb

		$pill.Add_MouseLeftButtonUp({
			param($sender, $e)
			$e.Handled = $true
			$data = $sender.Tag
			$shiftHeld = ([System.Windows.Input.Keyboard]::Modifiers -band [System.Windows.Input.ModifierKeys]::Shift) -ne 0
			$doWrap = $script:DockState.wrapClipboard -or $shiftHeld
			$payload = [string]$data.text
			$wrapped = $false
			if ($doWrap) {
				try {
					if ([System.Windows.Clipboard]::ContainsText()) {
						$clip = [System.Windows.Clipboard]::GetText()
						if ($clip -and $clip.Trim().Length -gt 0) {
							$payload = "$payload`n`n$clip"
							$wrapped = $true
						}
					}
				} catch {}
			}
			try {
				[System.Windows.Clipboard]::SetText($payload)
				if ($wrapped) {
					Show-Toast "$ChCheck Wrapped clipboard with `"$($data.label)`""
				} else {
					Show-Toast "$ChCheck Copied `"$($data.label)`""
				}
			} catch {
				Show-Toast "Clipboard busy" $true
			}
		})
		$PromptsPanel.Children.Add($pill) | Out-Null
	}
}

function Render-SummaryPills {
	param([hashtable]$Theme, [array]$OrderedCards)
	$SummaryPills.Children.Clear()
	if (-not $OrderedCards -or $OrderedCards.Count -eq 0) { return }

	$pillBg = ConvertTo-Brush $Theme.pill 215
	$mutedBrush = ConvertTo-Brush $Theme.muted
	$fgBrush = ConvertTo-Brush $Theme.fg

	# Best headroom account (highest lowest-remaining % among healthy accounts)
	$okCards = @($OrderedCards | Where-Object { $_.status -eq "ok" -and $_.lowestRem -le 100 })
	if ($okCards.Count -gt 0) {
		$best = $okCards | Sort-Object -Property lowestRem -Descending | Select-Object -First 1
		$usedBest = [int][Math]::Round(100.0 - $best.lowestRem)
		$bAccent = if ($Theme.accents.ContainsKey($best.providerId)) { $Theme.accents[$best.providerId] } else { $Theme.info }

		$p1 = New-Object System.Windows.Controls.Border
		$p1.CornerRadius = New-Object System.Windows.CornerRadius(7)
		$p1.Padding = New-Object System.Windows.Thickness(10, 3, 10, 3)
		$p1.Background = $pillBg
		$p1.Margin = New-Object System.Windows.Thickness(0, 0, 8, 0)
		$sp1 = New-Object System.Windows.Controls.StackPanel
		$sp1.Orientation = "Horizontal"
		$t1a = New-Object System.Windows.Controls.TextBlock
		$t1a.Text = "Best headroom: "
		$t1a.Foreground = $mutedBrush
		$t1a.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
		$t1a.FontSize = 12
		$t1b = New-Object System.Windows.Controls.TextBlock
		$t1b.Text = "$($best.providerName) $($best.title)"
		$t1b.Foreground = ConvertTo-Brush $bAccent
		$t1b.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI Semibold"
		$t1b.FontSize = 12
		$t1c = New-Object System.Windows.Controls.TextBlock
		$t1c.Text = " ($usedBest% used)"
		$t1c.Foreground = $fgBrush
		$t1c.FontFamily = New-Object System.Windows.Media.FontFamily "Consolas"
		$t1c.FontSize = 11.5
		$t1c.VerticalAlignment = "Center"
		$sp1.Children.Add($t1a) | Out-Null
		$sp1.Children.Add($t1b) | Out-Null
		$sp1.Children.Add($t1c) | Out-Null
		$p1.Child = $sp1
		$SummaryPills.Children.Add($p1) | Out-Null
	}

	# Soonest reset across all visible accounts
	$soonest = $null
	$soonestMs = [double]::PositiveInfinity
	foreach ($c in $okCards) {
		foreach ($w in $c.windows) {
			if (-not $w.resetsAt) { continue }
			try {
				$ms = [DateTimeOffset]::Parse([string]$w.resetsAt).ToUnixTimeMilliseconds()
				if ($ms -lt $soonestMs -and $ms -gt [DateTimeOffset]::Now.ToUnixTimeMilliseconds()) {
					$soonestMs = $ms
					$soonest = @{ card = $c; window = $w }
				}
			} catch {}
		}
	}
	if ($soonest) {
		$cd = Format-Countdown ([string]$soonest.window.resetsAt)
		$p2 = New-Object System.Windows.Controls.Border
		$p2.CornerRadius = New-Object System.Windows.CornerRadius(7)
		$p2.Padding = New-Object System.Windows.Thickness(10, 3, 10, 3)
		$p2.Background = $pillBg
		$sp2 = New-Object System.Windows.Controls.StackPanel
		$sp2.Orientation = "Horizontal"
		$t2a = New-Object System.Windows.Controls.TextBlock
		$t2a.Text = "Next reset: "
		$t2a.Foreground = $mutedBrush
		$t2a.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
		$t2a.FontSize = 12
		$t2b = New-Object System.Windows.Controls.TextBlock
		$t2b.Text = "$cd"
		$t2b.Foreground = ConvertTo-Brush $Theme.info
		$t2b.FontFamily = New-Object System.Windows.Media.FontFamily "Consolas"
		$t2b.FontSize = 12
		$t2b.FontWeight = [System.Windows.FontWeights]::SemiBold
		$t2c = New-Object System.Windows.Controls.TextBlock
		$t2c.Text = " $ChMidDot $($soonest.card.providerName) $($soonest.card.title)"
		$t2c.Foreground = $mutedBrush
		$t2c.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
		$t2c.FontSize = 12
		$sp2.Children.Add($t2a) | Out-Null
		$sp2.Children.Add($t2b) | Out-Null
		$sp2.Children.Add($t2c) | Out-Null
		$p2.Child = $sp2
		$SummaryPills.Children.Add($p2) | Out-Null
	}
}

function New-WindowBarRow {
	param(
		[object]$WindowItem,
		[hashtable]$Theme,
		[System.Windows.Media.Brush]$AccentBrush,
		[bool]$IsHub
	)
	$s = $script:QmSettings
	$fgBrush    = ConvertTo-Brush $Theme.fg
	$mutedBrush = ConvertTo-Brush $Theme.muted
	$faintBrush = ConvertTo-Brush $Theme.faint
	$trackBrush = ConvertTo-Brush $Theme.track 195
	$warnBrush  = ConvertTo-Brush $Theme.warn
	$badBrush   = ConvertTo-Brush $Theme.bad

	$rem = if ($null -ne $WindowItem.percentRemaining) { [Math]::Max(0.0, [Math]::Min(100.0, [double]$WindowItem.percentRemaining)) } else { 0.0 }
	$used = [Math]::Max(0.0, [Math]::Min(100.0, 100.0 - $rem))
	$shownPct = if ($s.percentMode -eq "remaining") { [int][Math]::Round($rem) } else { [int][Math]::Round($used) }
	$fillPct = if ($s.percentMode -eq "remaining") { $rem } else { $used }

	$barBrush = if ($rem -le 10) { $badBrush } elseif ($rem -le 25) { $warnBrush } else { $AccentBrush }
	$pctBrush = if ($rem -le 10) { $badBrush } elseif ($rem -le 25) { $warnBrush } else { $fgBrush }
	$countdown = Format-Countdown ([string]$WindowItem.resetsAt)
	$clockStr  = Format-ResetClock ([string]$WindowItem.resetsAt)

	if ($IsHub) {
		# Rich spacious 2-line meter for full-width Portrait Hub cards.
		$wrap = New-Object System.Windows.Controls.StackPanel
		$topGrid = New-Object System.Windows.Controls.Grid
		$topGrid.Margin = New-Object System.Windows.Thickness(0, 0, 0, 5)
		$c0 = New-Object System.Windows.Controls.ColumnDefinition
		$c0.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
		$c1 = New-Object System.Windows.Controls.ColumnDefinition
		$c1.Width = [System.Windows.GridLength]::Auto
		$topGrid.ColumnDefinitions.Add($c0)
		$topGrid.ColumnDefinitions.Add($c1)

		$lbl = New-Object System.Windows.Controls.TextBlock
		$lbl.Text = [string]$WindowItem.label
		$lbl.Foreground = $mutedBrush
		$lbl.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI Semibold"
		$lbl.FontSize = 13
		$lbl.VerticalAlignment = "Center"
		$topGrid.Children.Add($lbl) | Out-Null

		$right = New-Object System.Windows.Controls.StackPanel
		$right.Orientation = "Horizontal"
		$right.VerticalAlignment = "Center"
		if ($countdown) {
			$rst = New-Object System.Windows.Controls.TextBlock
			$rst.Text = if ($clockStr) { "$countdown $ChMidDot $clockStr" } else { $countdown }
			$rst.Foreground = $faintBrush
			$rst.FontFamily = New-Object System.Windows.Media.FontFamily "Consolas"
			$rst.FontSize = 12
			$rst.VerticalAlignment = "Center"
			$rst.Margin = New-Object System.Windows.Thickness(0, 1, 10, 0)
			$right.Children.Add($rst) | Out-Null
		}
		$pct = New-Object System.Windows.Controls.TextBlock
		$pct.Text = "$shownPct%"
		$pct.Foreground = $pctBrush
		$pct.FontFamily = New-Object System.Windows.Media.FontFamily "Consolas"
		$pct.FontSize = 13.5
		$pct.FontWeight = [System.Windows.FontWeights]::Bold
		$pct.Width = 38
		$pct.TextAlignment = "Right"
		$right.Children.Add($pct) | Out-Null
		[System.Windows.Controls.Grid]::SetColumn($right, 1)
		$topGrid.Children.Add($right) | Out-Null

		$barHost = New-Object System.Windows.Controls.Border
		$barHost.Height = 7
		$barHost.CornerRadius = New-Object System.Windows.CornerRadius(3.5)
		$barHost.Background = $trackBrush
		$barHost.ClipToBounds = $true
		$barGrid = New-Object System.Windows.Controls.Grid
		$fillCol = New-Object System.Windows.Controls.ColumnDefinition
		$emptyCol = New-Object System.Windows.Controls.ColumnDefinition
		$clamped = if ($fillPct -gt 0 -and $fillPct -lt 3) { 3.0 } else { $fillPct }
		$fillCol.Width = New-Object System.Windows.GridLength($clamped, [System.Windows.GridUnitType]::Star)
		$emptyCol.Width = New-Object System.Windows.GridLength([Math]::Max(0.0, 100.0 - $clamped), [System.Windows.GridUnitType]::Star)
		$barGrid.ColumnDefinitions.Add($fillCol)
		$barGrid.ColumnDefinitions.Add($emptyCol)
		if ($clamped -gt 0) {
			$fillBar = New-Object System.Windows.Controls.Border
			$fillBar.CornerRadius = New-Object System.Windows.CornerRadius(3.5)
			$fillBar.Background = $barBrush
			$barGrid.Children.Add($fillBar) | Out-Null
		}
		$barHost.Child = $barGrid

		$wrap.Children.Add($topGrid) | Out-Null
		$wrap.Children.Add($barHost) | Out-Null
		return $wrap
	}

	# Compact single-line bar row for Compact Dock mode.
	$rowGrid = New-Object System.Windows.Controls.Grid
	if ($clockStr) {
		$rowGrid.ToolTip = "$($WindowItem.label): ${shownPct}% $($s.percentMode)  $ChMidDot  Resets in $countdown ($clockStr)"
	}
	$colLabel = New-Object System.Windows.Controls.ColumnDefinition
	$colLabel.Width = New-Object System.Windows.GridLength(50)
	$colBar = New-Object System.Windows.Controls.ColumnDefinition
	$colBar.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
	$colReset = New-Object System.Windows.Controls.ColumnDefinition
	$colReset.Width = New-Object System.Windows.GridLength(46)
	$colPct = New-Object System.Windows.Controls.ColumnDefinition
	$colPct.Width = New-Object System.Windows.GridLength(34)
	$rowGrid.ColumnDefinitions.Add($colLabel)
	$rowGrid.ColumnDefinitions.Add($colBar)
	$rowGrid.ColumnDefinitions.Add($colReset)
	$rowGrid.ColumnDefinitions.Add($colPct)

	$lbl = New-Object System.Windows.Controls.TextBlock
	$lbl.Text = [string]$WindowItem.label
	$lbl.Foreground = $mutedBrush
	$lbl.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
	$lbl.FontSize = 11.5
	$lbl.VerticalAlignment = "Center"
	$rowGrid.Children.Add($lbl) | Out-Null

	$barHost = New-Object System.Windows.Controls.Border
	$barHost.Height = 6
	$barHost.CornerRadius = New-Object System.Windows.CornerRadius(3)
	$barHost.Background = $trackBrush
	$barHost.VerticalAlignment = "Center"
	$barHost.Margin = New-Object System.Windows.Thickness(4, 1, 8, 0)
	$barHost.ClipToBounds = $true
	$barGrid = New-Object System.Windows.Controls.Grid
	$fillCol = New-Object System.Windows.Controls.ColumnDefinition
	$emptyCol = New-Object System.Windows.Controls.ColumnDefinition
	$clamped = if ($fillPct -gt 0 -and $fillPct -lt 4) { 4.0 } else { $fillPct }
	$fillCol.Width = New-Object System.Windows.GridLength($clamped, [System.Windows.GridUnitType]::Star)
	$emptyCol.Width = New-Object System.Windows.GridLength([Math]::Max(0.0, 100.0 - $clamped), [System.Windows.GridUnitType]::Star)
	$barGrid.ColumnDefinitions.Add($fillCol)
	$barGrid.ColumnDefinitions.Add($emptyCol)
	if ($clamped -gt 0) {
		$fillBar = New-Object System.Windows.Controls.Border
		$fillBar.CornerRadius = New-Object System.Windows.CornerRadius(3)
		$fillBar.Background = $barBrush
		$barGrid.Children.Add($fillBar) | Out-Null
	}
	$barHost.Child = $barGrid
	[System.Windows.Controls.Grid]::SetColumn($barHost, 1)
	$rowGrid.Children.Add($barHost) | Out-Null

	if ($countdown) {
		$rst = New-Object System.Windows.Controls.TextBlock
		$rst.Text = $countdown
		$rst.Foreground = $mutedBrush
		$rst.FontFamily = New-Object System.Windows.Media.FontFamily "Consolas"
		$rst.FontSize = 10.5
		$rst.TextAlignment = "Right"
		$rst.VerticalAlignment = "Center"
		$rst.Margin = New-Object System.Windows.Thickness(0, 1, 2, 0)
		[System.Windows.Controls.Grid]::SetColumn($rst, 2)
		$rowGrid.Children.Add($rst) | Out-Null
	}

	$pct = New-Object System.Windows.Controls.TextBlock
	$pct.Text = "$shownPct%"
	$pct.Foreground = $pctBrush
	$pct.FontFamily = New-Object System.Windows.Media.FontFamily "Consolas"
	$pct.FontSize = 11.5
	$pct.FontWeight = [System.Windows.FontWeights]::SemiBold
	$pct.TextAlignment = "Right"
	$pct.VerticalAlignment = "Center"
	[System.Windows.Controls.Grid]::SetColumn($pct, 3)
	$rowGrid.Children.Add($pct) | Out-Null

	return $rowGrid
}

function Render-Accounts {
	$theme = Apply-ThemeChrome
	$isHub = ($script:DockState.layoutMode -eq "hub")

	if ($isHub) {
		Render-ActionRail $theme
	}

	if ($script:IsFetching) {
		$StatusText.Text = "sync"
	} else {
		$sec = $script:DockState.intervalSeconds
		$StatusText.Text = if ($sec -ge 60 -and ($sec % 60 -eq 0)) { "$([int]($sec / 60))m" } else { "${sec}s" }
	}
	$updatedNote = if ($script:LastUpdated) { "Updated $($script:LastUpdated.ToString('HH:mm:ss'))" } else { "Starting$ChEllipsis" }
	$HeaderBar.ToolTip = "$updatedNote  $ChMidDot  Double-click to refresh  $ChMidDot  Right-click for menu"

	if (-not $script:LastSnapshot) {
		$SummaryPills.Children.Clear()
		$msg = New-Object System.Windows.Controls.TextBlock
		$msg.Text = if ($script:LastError) { $script:LastError } else { "Loading quotas$ChEllipsis" }
		$msg.Foreground = ConvertTo-Brush $(if ($script:LastError) { $theme.bad } else { $theme.muted })
		$msg.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
		$msg.FontSize = if ($isHub) { 13.5 } else { 12 }
		$msg.Margin = New-Object System.Windows.Thickness(16, 14, 16, 14)
		$msg.TextWrapping = "Wrap"
		$QuotasHost.Child = $msg
		return
	}

	$cards = New-Object System.Collections.ArrayList
	$s = $script:QmSettings

	foreach ($prov in @($script:LastSnapshot.providers)) {
		$pidLower = ([string]$prov.id).ToLower()
		if ($s.hiddenProviders -contains $pidLower) { continue }
		foreach ($acc in @($prov.accounts)) {
			$label = [string]$acc.label
			$key = "$pidLower`:$($label.Trim().ToLower())"
			if ($s.hiddenAccounts -contains $key) { continue }
			$plan = if ($s.planOverrides.ContainsKey($key)) { $s.planOverrides[$key] } elseif ($acc.plan) { [string]$acc.plan } else { $null }
			$title = if ($s.cardTitle -eq "plan" -and $plan) { $plan } else { $label }

			$lowestRem = 999.0
			$soonestMs = [double]::PositiveInfinity
			foreach ($w in @($acc.windows)) {
				if ($null -ne $w.percentRemaining) {
					$rem = [double]$w.percentRemaining
					if ($rem -lt $lowestRem) { $lowestRem = $rem }
				}
				if ($w.resetsAt) {
					try {
						$ms = [DateTimeOffset]::Parse([string]$w.resetsAt).ToUnixTimeMilliseconds()
						if ($ms -lt $soonestMs) { $soonestMs = $ms }
					} catch {}
				}
			}

			$cards.Add([PSCustomObject]@{
				providerId   = $pidLower
				providerName = [string]$prov.name
				label        = $label
				title        = $title
				plan         = $plan
				email        = if ($acc.email) { [string]$acc.email } else { "" }
				status       = [string]$acc.status
				error        = if ($acc.error) { [string]$acc.error } else { "" }
				windows      = @($acc.windows)
				lowestRem    = $lowestRem
				soonestMs    = $soonestMs
				key          = $key
			}) | Out-Null
		}
	}

	if ($cards.Count -eq 0) {
		$SummaryPills.Children.Clear()
		$empty = New-Object System.Windows.Controls.TextBlock
		$empty.Text = "No visible accounts"
		$empty.Foreground = ConvertTo-Brush $theme.muted
		$empty.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
		$empty.FontSize = if ($isHub) { 13.5 } else { 12 }
		$empty.Margin = New-Object System.Windows.Thickness(16, 14, 16, 14)
		$QuotasHost.Child = $empty
		return
	}

	$ordered = @(switch ($s.sortBy) {
		"label" { $cards | Sort-Object { $_.label.ToLower() }, key }
		"usage" { $cards | Sort-Object lowestRem, key }
		"reset" { $cards | Sort-Object soonestMs, key }
		default { $cards }
	})

	if ($isHub) {
		Render-SummaryPills $theme $ordered
	}

	$dividerBrush = ConvertTo-Brush $theme.border 130
	$cardBgBrush  = ConvertTo-Brush $theme.card 215
	$cardBorder   = ConvertTo-Brush $theme.border 155
	$fgBrush      = ConvertTo-Brush $theme.fg
	$faintBrush   = ConvertTo-Brush $theme.faint
	$badBrush     = ConvertTo-Brush $theme.bad

	if ($isHub) {
		# Horizontal multi-column grid of spacious cards.
		$grid = New-Object System.Windows.Controls.Primitives.UniformGrid
		$grid.Columns = [Math]::Min(3, [Math]::Max(1, $ordered.Count))
		$grid.Margin = New-Object System.Windows.Thickness(12, 12, 12, 12)

		foreach ($card in $ordered) {
			$accentHex = if ($theme.accents.ContainsKey($card.providerId)) { $theme.accents[$card.providerId] } else { $theme.info }
			$accentBrush = ConvertTo-Brush $accentHex

			$box = New-Object System.Windows.Controls.Border
			$box.Background = $cardBgBrush
			$box.BorderBrush = $cardBorder
			$box.BorderThickness = New-Object System.Windows.Thickness(1)
			$box.CornerRadius = New-Object System.Windows.CornerRadius(12)
			$box.Padding = New-Object System.Windows.Thickness(15, 12, 15, 13)
			$box.Margin = New-Object System.Windows.Thickness(5, 0, 5, 0)

			$stack = New-Object System.Windows.Controls.StackPanel

			# Card header: dot + Provider + Plan + email
			$hdr = New-Object System.Windows.Controls.Grid
			$hdr.Margin = New-Object System.Windows.Thickness(0, 0, 0, 11)
			$c0 = New-Object System.Windows.Controls.ColumnDefinition
			$c0.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
			$c1 = New-Object System.Windows.Controls.ColumnDefinition
			$c1.Width = [System.Windows.GridLength]::Auto
			$hdr.ColumnDefinitions.Add($c0)
			$hdr.ColumnDefinitions.Add($c1)

			$leftTitle = New-Object System.Windows.Controls.StackPanel
			$leftTitle.Orientation = "Horizontal"
			$leftTitle.VerticalAlignment = "Center"

			$dot = New-Object System.Windows.Shapes.Ellipse
			$dot.Width = 8
			$dot.Height = 8
			$dot.Fill = if ($card.status -eq "error") { $badBrush } else { $accentBrush }
			$dot.VerticalAlignment = "Center"
			$dot.Margin = New-Object System.Windows.Thickness(0, 1, 8, 0)
			$leftTitle.Children.Add($dot) | Out-Null

			$provText = New-Object System.Windows.Controls.TextBlock
			$provText.Text = $card.providerName
			$provText.Foreground = $accentBrush
			$provText.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI Semibold"
			$provText.FontSize = 14.5
			$provText.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)
			$leftTitle.Children.Add($provText) | Out-Null

			$nameText = New-Object System.Windows.Controls.TextBlock
			$nameText.Text = $card.title
			$nameText.Foreground = $fgBrush
			$nameText.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI Bold"
			$nameText.FontSize = 14.5
			$leftTitle.Children.Add($nameText) | Out-Null
			$hdr.Children.Add($leftTitle) | Out-Null

			if ($s.emailDisplay -ne "hidden" -and $card.email) {
				$em = New-Object System.Windows.Controls.TextBlock
				$em.Text = $card.email
				$em.Foreground = $faintBrush
				$em.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
				$em.FontSize = 11.5
				$em.VerticalAlignment = "Center"
				$em.Margin = New-Object System.Windows.Thickness(8, 1, 0, 0)
				[System.Windows.Controls.Grid]::SetColumn($em, 1)
				$hdr.Children.Add($em) | Out-Null
			}
			$stack.Children.Add($hdr) | Out-Null

			if ($card.status -eq "error") {
				$errText = New-Object System.Windows.Controls.TextBlock
				$errText.Text = "$ChCross $($card.error)"
				$errText.Foreground = $badBrush
				$errText.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
				$errText.FontSize = 12.5
				$errText.TextWrapping = "Wrap"
				$stack.Children.Add($errText) | Out-Null
			} else {
				$wIdx = 0
				foreach ($w in $card.windows) {
					$row = New-WindowBarRow $w $theme $accentBrush $true
					if ($wIdx -gt 0) { $row.Margin = New-Object System.Windows.Thickness(0, 10, 0, 0) }
					$stack.Children.Add($row) | Out-Null
					$wIdx++
				}
			}

			$box.Child = $stack
			$grid.Children.Add($box) | Out-Null
		}

		$QuotasHost.Child = $grid
		return
	}

	# Compact Dock vertical stack
	$list = New-Object System.Windows.Controls.StackPanel
	$idx = 0
	foreach ($card in $ordered) {
		$accentHex = if ($theme.accents.ContainsKey($card.providerId)) { $theme.accents[$card.providerId] } else { $theme.info }
		$accentBrush = ConvertTo-Brush $accentHex

		$section = New-Object System.Windows.Controls.Border
		$section.Padding = New-Object System.Windows.Thickness(13, 9, 13, 10)
		if ($idx -gt 0) {
			$section.BorderThickness = New-Object System.Windows.Thickness(0, 1, 0, 0)
			$section.BorderBrush = $dividerBrush
		}
		if ($card.email) {
			$section.ToolTip = "$($card.providerName) $($card.title) ($($card.email))"
		}

		$stack = New-Object System.Windows.Controls.StackPanel

		$titleGrid = New-Object System.Windows.Controls.Grid
		$titleGrid.Margin = New-Object System.Windows.Thickness(0, 0, 0, 6)
		$c0 = New-Object System.Windows.Controls.ColumnDefinition
		$c0.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
		$c1 = New-Object System.Windows.Controls.ColumnDefinition
		$c1.Width = [System.Windows.GridLength]::Auto
		$titleGrid.ColumnDefinitions.Add($c0)
		$titleGrid.ColumnDefinitions.Add($c1)

		$leftTitle = New-Object System.Windows.Controls.StackPanel
		$leftTitle.Orientation = "Horizontal"
		$leftTitle.VerticalAlignment = "Center"

		$dot = New-Object System.Windows.Shapes.Ellipse
		$dot.Width = 6.5
		$dot.Height = 6.5
		$dot.Fill = if ($card.status -eq "error") { $badBrush } else { $accentBrush }
		$dot.VerticalAlignment = "Center"
		$dot.Margin = New-Object System.Windows.Thickness(0, 1, 6, 0)
		$leftTitle.Children.Add($dot) | Out-Null

		$provText = New-Object System.Windows.Controls.TextBlock
		$provText.Text = $card.providerName
		$provText.Foreground = $accentBrush
		$provText.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI Semibold"
		$provText.FontSize = 12
		$provText.Margin = New-Object System.Windows.Thickness(0, 0, 5, 0)
		$leftTitle.Children.Add($provText) | Out-Null

		$nameText = New-Object System.Windows.Controls.TextBlock
		$nameText.Text = $card.title
		$nameText.Foreground = $fgBrush
		$nameText.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI Semibold"
		$nameText.FontSize = 12
		$leftTitle.Children.Add($nameText) | Out-Null
		$titleGrid.Children.Add($leftTitle) | Out-Null

		if ($s.emailDisplay -ne "hidden" -and $card.email) {
			$emailHint = New-Object System.Windows.Controls.TextBlock
			$shortEmail = $card.email.Split("@")[0]
			if ($shortEmail.Length -gt 12) { $shortEmail = $shortEmail.Substring(0, 11) + $ChEllipsis }
			$emailHint.Text = $shortEmail
			$emailHint.Foreground = $faintBrush
			$emailHint.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
			$emailHint.FontSize = 10.5
			$emailHint.VerticalAlignment = "Center"
			$emailHint.Margin = New-Object System.Windows.Thickness(6, 0, 0, 0)
			[System.Windows.Controls.Grid]::SetColumn($emailHint, 1)
			$titleGrid.Children.Add($emailHint) | Out-Null
		}

		$stack.Children.Add($titleGrid) | Out-Null

		if ($card.status -eq "error") {
			$errText = New-Object System.Windows.Controls.TextBlock
			$errText.Text = "$ChCross $($card.error)"
			$errText.Foreground = $badBrush
			$errText.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
			$errText.FontSize = 11
			$errText.TextWrapping = "Wrap"
			$stack.Children.Add($errText) | Out-Null
		} else {
			$wIdx = 0
			foreach ($w in $card.windows) {
				$row = New-WindowBarRow $w $theme $accentBrush $false
				if ($wIdx -gt 0) { $row.Margin = New-Object System.Windows.Thickness(0, 5, 0, 0) }
				$stack.Children.Add($row) | Out-Null
				$wIdx++
			}
		}

		$section.Child = $stack
		$list.Children.Add($section) | Out-Null
		$idx++
	}
	$QuotasHost.Child = $list
}

# Async non-blocking poll of `node quotameter.js --json --all` (zero console flash).
$script:PollWatcher = New-Object System.Windows.Threading.DispatcherTimer
$script:PollWatcher.Interval = [TimeSpan]::FromMilliseconds(150)
$script:StdOutTask = $null
$script:StdErrTask = $null

$script:PollWatcher.Add_Tick({
	if (-not $script:ActiveProcess) {
		$script:PollWatcher.Stop()
		return
	}
	if (-not $script:ActiveProcess.HasExited) { return }
	$script:PollWatcher.Stop()
	$proc = $script:ActiveProcess
	$script:ActiveProcess = $null
	$script:IsFetching = $false

	try {
		$outText = if ($script:StdOutTask) { $script:StdOutTask.GetAwaiter().GetResult() } else { "" }
		$errText = if ($script:StdErrTask) { $script:StdErrTask.GetAwaiter().GetResult() } else { "" }
		if ($proc.ExitCode -eq 0 -and $outText.Trim()) {
			$script:LastSnapshot = $outText | ConvertFrom-Json
			$script:LastUpdated = [DateTime]::Now
			$script:LastError = $null
		} else {
			$script:LastError = if ($errText.Trim()) { $errText.Trim().Split("`n")[0] } else { "Failed to load quota" }
		}
	} catch {
		$script:LastError = $_.Exception.Message
	} finally {
		$proc.Dispose()
		$script:StdOutTask = $null
		$script:StdErrTask = $null
	}

	$script:QmSettings = Get-QmSettings
	$script:HubConfig = Get-HubConfig
	Render-Accounts
})

function Start-QuotaRefresh {
	if ($script:IsFetching) { return }
	$script:IsFetching = $true
	$script:QmSettings = Get-QmSettings
	$script:HubConfig = Get-HubConfig
	Apply-ThemeChrome | Out-Null
	$StatusText.Text = "sync"

	try {
		$psi = New-Object System.Diagnostics.ProcessStartInfo
		$psi.FileName = $NodePath
		$psi.Arguments = "`"$EntryScript`" --json --all"
		$psi.UseShellExecute = $false
		$psi.CreateNoWindow = $true
		$psi.RedirectStandardOutput = $true
		$psi.RedirectStandardError = $true
		$psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
		$psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

		$proc = [System.Diagnostics.Process]::Start($psi)
		$script:ActiveProcess = $proc
		$script:StdOutTask = $proc.StandardOutput.ReadToEndAsync()
		$script:StdErrTask = $proc.StandardError.ReadToEndAsync()
		$script:PollWatcher.Start()
	} catch {
		$script:IsFetching = $false
		$script:LastError = $_.Exception.Message
		Render-Accounts
	}
}

# Periodic refresh timer.
$script:RefreshTimer = New-Object System.Windows.Threading.DispatcherTimer
$script:RefreshTimer.Interval = [TimeSpan]::FromSeconds($script:DockState.intervalSeconds)
$script:RefreshTimer.Add_Tick({ Start-QuotaRefresh })

# Header action buttons & Wrap Clipboard toggle.
$BtnRefresh.Add_MouseEnter({ param($s, $e) if ($s.Resources.Contains("HoverBg")) { $s.Background = $s.Resources["HoverBg"] } })
$BtnRefresh.Add_MouseLeave({ param($s, $e) if ($s.Resources.Contains("NormalBg")) { $s.Background = $s.Resources["NormalBg"] } })
$BtnRefresh.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; Start-QuotaRefresh })

$BtnEdit.Add_MouseEnter({ param($s, $e) if ($s.Resources.Contains("HoverBg")) { $s.Background = $s.Resources["HoverBg"] } })
$BtnEdit.Add_MouseLeave({ param($s, $e) if ($s.Resources.Contains("NormalBg")) { $s.Background = $s.Resources["NormalBg"] } })
$BtnEdit.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; Open-HubConfigFile })

$WrapToggle.Add_MouseLeftButtonUp({
	param($s, $e)
	$e.Handled = $true
	$script:DockState.wrapClipboard = -not $script:DockState.wrapClipboard
	Save-DockState $script:DockState
	Apply-ThemeChrome | Out-Null
})

# Right-click context menu.
function Build-ContextMenu {
	$menu = New-Object System.Windows.Controls.ContextMenu

	$miRefresh = New-Object System.Windows.Controls.MenuItem
	$miRefresh.Header = "Refresh now"
	$miRefresh.Add_Click({ Start-QuotaRefresh })
	$menu.Items.Add($miRefresh) | Out-Null

	$miEdit = New-Object System.Windows.Controls.MenuItem
	$miEdit.Header = "Edit launchers & prompts..."
	$miEdit.Add_Click({ Open-HubConfigFile })
	$menu.Items.Add($miEdit) | Out-Null

	$menu.Items.Add((New-Object System.Windows.Controls.Separator)) | Out-Null

	# Layout submenu
	$miLayout = New-Object System.Windows.Controls.MenuItem
	$miLayout.Header = "Layout"
	foreach ($pair in @(
		@{ id = "hub";     label = "Portrait AI Hub (Full Width)" },
		@{ id = "compact"; label = "Compact Dock" }
	)) {
		$item = New-Object System.Windows.Controls.MenuItem
		$item.Header = $pair.label
		$item.Tag = $pair.id
		$item.IsCheckable = $true
		$item.IsChecked = ($script:DockState.layoutMode -eq $pair.id)
		$item.Add_Click({
			param($sender, $e)
			$script:DockState.layoutMode = [string]$sender.Tag
			Save-DockState $script:DockState
			Render-Accounts
			Apply-SavedPosition
		})
		$miLayout.Items.Add($item) | Out-Null
	}
	$menu.Items.Add($miLayout) | Out-Null

	# Appearance submenu
	$miAppearance = New-Object System.Windows.Controls.MenuItem
	$miAppearance.Header = "Appearance"
	foreach ($pair in @(
		@{ id = "auto";  label = "Follow Windows (Auto)" },
		@{ id = "dark";  label = "Dark" },
		@{ id = "light"; label = "Light" }
	)) {
		$item = New-Object System.Windows.Controls.MenuItem
		$item.Header = $pair.label
		$item.Tag = $pair.id
		$item.IsCheckable = $true
		$item.IsChecked = ($script:DockState.colorMode -eq $pair.id)
		$item.Add_Click({
			param($sender, $e)
			$script:DockState.colorMode = [string]$sender.Tag
			Save-DockState $script:DockState
			Render-Accounts
		})
		$miAppearance.Items.Add($item) | Out-Null
	}
	$menu.Items.Add($miAppearance) | Out-Null

	# Pin mode submenu
	$miPin = New-Object System.Windows.Controls.MenuItem
	$miPin.Header = "Window layer"
	foreach ($pair in @(
		@{ id = "desktop"; label = "Pin to Desktop (behind apps)" },
		@{ id = "topmost"; label = "Always on Top" }
	)) {
		$item = New-Object System.Windows.Controls.MenuItem
		$item.Header = $pair.label
		$item.Tag = $pair.id
		$item.IsCheckable = $true
		$item.IsChecked = ($script:DockState.pinMode -eq $pair.id)
		$item.Add_Click({
			param($sender, $e)
			$script:DockState.pinMode = [string]$sender.Tag
			Save-DockState $script:DockState
			Apply-PinMode
		})
		$miPin.Items.Add($item) | Out-Null
	}
	$menu.Items.Add($miPin) | Out-Null

	if ($script:DockState.layoutMode -eq "compact") {
		$miScale = New-Object System.Windows.Controls.MenuItem
		$miScale.Header = "Size"
		foreach ($pair in @(
			@{ val = 1.0;  label = "Small (100%)" },
			@{ val = 1.2;  label = "Medium (120%)" },
			@{ val = 1.4;  label = "Large (140%)" },
			@{ val = 1.65; label = "XL (165%)" },
			@{ val = 1.9;  label = "XXL (190%)" }
		)) {
			$item = New-Object System.Windows.Controls.MenuItem
			$item.Header = $pair.label
			$item.Tag = $pair.val
			$item.IsCheckable = $true
			$item.IsChecked = ([Math]::Abs($script:DockState.scale - $pair.val) -lt 0.05)
			$item.Add_Click({
				param($sender, $e)
				$script:DockState.scale = [double]$sender.Tag
				Save-DockState $script:DockState
				Apply-ThemeChrome | Out-Null
			})
			$miScale.Items.Add($item) | Out-Null
		}
		$menu.Items.Add($miScale) | Out-Null
	}

	# Opacity submenu
	$miOpacity = New-Object System.Windows.Controls.MenuItem
	$miOpacity.Header = "Glass opacity"
	foreach ($pct in @(70, 80, 88, 94, 100)) {
		$item = New-Object System.Windows.Controls.MenuItem
		$item.Header = "$pct%"
		$val = $pct / 100.0
		$item.Tag = $val
		$item.IsCheckable = $true
		$item.IsChecked = ([Math]::Abs($script:DockState.opacity - $val) -lt 0.03)
		$item.Add_Click({
			param($sender, $e)
			$script:DockState.opacity = [double]$sender.Tag
			Save-DockState $script:DockState
			Render-Accounts
		})
		$miOpacity.Items.Add($item) | Out-Null
	}
	$menu.Items.Add($miOpacity) | Out-Null

	# Refresh interval submenu
	$miInterval = New-Object System.Windows.Controls.MenuItem
	$miInterval.Header = "Refresh interval"
	foreach ($pair in @(
		@{ sec = 30;  label = "30 seconds" },
		@{ sec = 60;  label = "1 minute" },
		@{ sec = 120; label = "2 minutes" },
		@{ sec = 300; label = "5 minutes" }
	)) {
		$item = New-Object System.Windows.Controls.MenuItem
		$item.Header = $pair.label
		$item.Tag = $pair.sec
		$item.IsCheckable = $true
		$item.IsChecked = ($script:DockState.intervalSeconds -eq $pair.sec)
		$item.Add_Click({
			param($sender, $e)
			$secs = [int]$sender.Tag
			$script:DockState.intervalSeconds = $secs
			$script:RefreshTimer.Interval = [TimeSpan]::FromSeconds($secs)
			Save-DockState $script:DockState
			Render-Accounts
		})
		$miInterval.Items.Add($item) | Out-Null
	}
	$menu.Items.Add($miInterval) | Out-Null

	$miLock = New-Object System.Windows.Controls.MenuItem
	$miLock.Header = "Lock position"
	$miLock.IsCheckable = $true
	$miLock.IsChecked = $script:DockState.locked
	$miLock.Add_Click({
		$script:DockState.locked = -not $script:DockState.locked
		Save-DockState $script:DockState
	})
	$menu.Items.Add($miLock) | Out-Null

	$miResetPos = New-Object System.Windows.Controls.MenuItem
	$miResetPos.Header = "Snap to portrait monitor"
	$miResetPos.Add_Click({
		$pos = Get-DefaultPositionDips $window $script:DockState.layoutMode
		$window.Left = $pos.left
		$window.Top  = $pos.top
		if ($script:DockState.layoutMode -eq "hub") {
			$script:DockState.hubLeft = $pos.left
			$script:DockState.hubTop  = $pos.top
		} else {
			$script:DockState.left = $pos.left
			$script:DockState.top  = $pos.top
		}
		Save-DockState $script:DockState
	})
	$menu.Items.Add($miResetPos) | Out-Null

	$menu.Items.Add((New-Object System.Windows.Controls.Separator)) | Out-Null

	$miAutoStart = New-Object System.Windows.Controls.MenuItem
	$miAutoStart.Header = "Start with Windows"
	$miAutoStart.IsCheckable = $true
	$miAutoStart.IsChecked = Test-AutoStartEnabled
	$miAutoStart.Add_Click({
		$next = -not (Test-AutoStartEnabled)
		Set-AutoStart $next
	})
	$menu.Items.Add($miAutoStart) | Out-Null

	$menu.Items.Add((New-Object System.Windows.Controls.Separator)) | Out-Null

	$miQuit = New-Object System.Windows.Controls.MenuItem
	$miQuit.Header = "Quit QuotaMeter Dock"
	$miQuit.Add_Click({ $window.Close() })
	$menu.Items.Add($miQuit) | Out-Null

	return $menu
}

$OuterShell.Add_MouseRightButtonUp({
	param($sender, $e)
	$menu = Build-ContextMenu
	$menu.PlacementTarget = $OuterShell
	$menu.IsOpen = $true
	$e.Handled = $true
})

# Drag to move anywhere (unless locked, and skipping clickable pill buttons); double-click header to refresh.
$HeaderBar.Add_MouseLeftButtonDown({
	param($sender, $e)
	if ($e.ClickCount -eq 2) {
		Start-QuotaRefresh
		$e.Handled = $true
	}
})

$OuterShell.Add_MouseLeftButtonDown({
	param($sender, $e)
	if ($e.ClickCount -eq 1 -and -not $script:DockState.locked) {
		# Do not start a window drag when clicking an interactive Hand-cursor pill button.
		$src = $e.OriginalSource
		while ($src -and $src -ne $OuterShell) {
			if ($src -is [System.Windows.FrameworkElement] -and $src.Cursor -eq [System.Windows.Input.Cursors]::Hand) {
				return
			}
			$src = [System.Windows.Media.VisualTreeHelper]::GetParent($src)
		}
		try {
			$window.DragMove()
			if ($script:DockState.layoutMode -eq "hub") {
				$script:DockState.hubLeft = [Math]::Round($window.Left, 1)
				$script:DockState.hubTop  = [Math]::Round($window.Top, 1)
			} else {
				$script:DockState.left = [Math]::Round($window.Left, 1)
				$script:DockState.top  = [Math]::Round($window.Top, 1)
			}
			Save-DockState $script:DockState
			if ($script:DockState.pinMode -eq "desktop") {
				[QuotaDockNative]::PinToBottom($script:Hwnd)
			}
		} catch {}
	}
})

# Initial window positioning + Win32 desktop pinning + live theme hook.
$window.Add_SourceInitialized({
	$helper = New-Object System.Windows.Interop.WindowInteropHelper($window)
	$script:Hwnd = $helper.Handle
	[QuotaDockNative]::MakeToolWindow($script:Hwnd)
	Apply-LayoutGeometry
	Apply-SavedPosition
	[QuotaDockNative]::AttachDesktopHook($script:Hwnd)
	Apply-PinMode
})

# React when Windows switches between Light and Dark mode (flag set natively by WM_SETTINGCHANGE).
$script:ThemeCheckTimer = New-Object System.Windows.Threading.DispatcherTimer
$script:ThemeCheckTimer.Interval = [TimeSpan]::FromSeconds(1)
$script:ThemeCheckTimer.Add_Tick({
	if ([QuotaDockNative]::ThemeDirty) {
		[QuotaDockNative]::ThemeDirty = $false
		if ($script:DockState.colorMode -eq "auto") {
			Render-Accounts
		}
	}
})

$window.Add_Loaded({
	Render-Accounts
	Start-QuotaRefresh
	$script:RefreshTimer.Start()
	$script:ThemeCheckTimer.Start()
})

$window.Add_Closed({
	$script:ToastTimer.Stop()
	$script:ThemeCheckTimer.Stop()
	$script:RefreshTimer.Stop()
	$script:PollWatcher.Stop()
	if ($script:ActiveProcess) {
		try { $script:ActiveProcess.Kill() } catch {}
		$script:ActiveProcess.Dispose()
	}
	try { $mutex.ReleaseMutex() } catch {}
	$mutex.Dispose()
})

$window.ShowDialog() | Out-Null
