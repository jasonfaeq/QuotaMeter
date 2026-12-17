<#
.SYNOPSIS
    QuotaMeter Compact Dock - native Windows WPF desktop widget.
.DESCRIPTION
    Frameless, translucent desktop dock pinned to your portrait monitor.
    Polls `quotameter.js --json` asynchronously without console flashes,
    respects `~/.quotameter-settings.json` (theme, hidden accounts, cardTitle,
    planOverrides, percentMode, sortBy), and persists its own position/options
    in `~/.quotameter-dock.json`.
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

# Win32 interop for tool-window hiding (no Alt-Tab/taskbar) and native-speed desktop Z-order pinning.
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
$RunRegPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$RunRegName = "QuotaMeterDock"

$NodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
$NodePath = if ($NodeCmd) { $NodeCmd.Source } else { "node.exe" }

# Mirror QuotaMeter's 6 curated truecolor themes.
$Themes = @{
	"night-owl" = @{
		panel = "#01111d"; chrome = "#0b253a"; border = "#1d3b53"; track = "#143550"
		fg = "#d6deeb"; muted = "#89a4bb"; faint = "#5f7e97"
		good = "#c5e478"; warn = "#ecc48d"; bad = "#ef5350"; brand = "#ecc48d"; info = "#82aaff"
		accents = @{ codex = "#82aaff"; claude = "#f78c6c"; antigravity = "#7fdbca" }
	}
	"tokyo-night" = @{
		panel = "#16161e"; chrome = "#24283b"; border = "#2f3549"; track = "#292e42"
		fg = "#c0caf5"; muted = "#9aa5ce"; faint = "#565f89"
		good = "#9ece6a"; warn = "#e0af68"; bad = "#f7768e"; brand = "#bb9af7"; info = "#7aa2f7"
		accents = @{ codex = "#7aa2f7"; claude = "#ff9e64"; antigravity = "#73daca" }
	}
	"catppuccin" = @{
		panel = "#181825"; chrome = "#26263a"; border = "#313244"; track = "#313244"
		fg = "#cdd6f4"; muted = "#a6adc8"; faint = "#6c7086"
		good = "#a6e3a1"; warn = "#f9e2af"; bad = "#f38ba8"; brand = "#cba6f7"; info = "#89b4fa"
		accents = @{ codex = "#89b4fa"; claude = "#fab387"; antigravity = "#94e2d5" }
	}
	"rose-pine" = @{
		panel = "#14121d"; chrome = "#26233a"; border = "#34304a"; track = "#2a273f"
		fg = "#e0def4"; muted = "#908caa"; faint = "#6e6a86"
		good = "#9ccfd8"; warn = "#f6c177"; bad = "#eb6f92"; brand = "#ebbcba"; info = "#c4a7e7"
		accents = @{ codex = "#c4a7e7"; claude = "#ebbcba"; antigravity = "#9ccfd8" }
	}
	"nord" = @{
		panel = "#1e222a"; chrome = "#2e3440"; border = "#3b4252"; track = "#343b49"
		fg = "#eceff4"; muted = "#b8c2d1"; faint = "#7b88a1"
		good = "#a3be8c"; warn = "#ebcb8b"; bad = "#bf616a"; brand = "#88c0d0"; info = "#88c0d0"
		accents = @{ codex = "#81a1c1"; claude = "#d08770"; antigravity = "#8fbcbb" }
	}
	"mono" = @{
		panel = "#090c10"; chrome = "#161b22"; border = "#262c36"; track = "#1f242c"
		fg = "#e6edf3"; muted = "#9198a1"; faint = "#656d76"
		good = "#d0d7de"; warn = "#d29922"; bad = "#f85149"; brand = "#ffffff"; info = "#c9d1d9"
		accents = @{ codex = "#c9d1d9"; claude = "#b1bac4"; antigravity = "#e6edf3" }
	}
}

# Catppuccin Latte light palette used when Windows is in Light mode (or Light override is selected).
$LightTheme = @{
	panel = "#eff1f5"; chrome = "#e6e9ef"; border = "#bcc0cc"; track = "#ccd0da"
	fg = "#4c4f69"; muted = "#6c6f85"; faint = "#8c8fa1"
	good = "#40a02b"; warn = "#df8e1d"; bad = "#d20f39"; brand = "#8839ef"; info = "#1e66f5"
	accents = @{ codex = "#1e66f5"; claude = "#fe640b"; antigravity = "#179299" }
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

function Get-DockState {
	$raw = Read-JsonFile $DockStatePath
	return @{
		left            = if ($raw -and $raw.PSObject.Properties["left"] -and $null -ne $raw.left) { [double]$raw.left } else { $null }
		top             = if ($raw -and $raw.PSObject.Properties["top"] -and $null -ne $raw.top) { [double]$raw.top } else { $null }
		pinMode         = if ($raw -and $raw.PSObject.Properties["pinMode"] -and $raw.pinMode -in @("desktop", "topmost")) { [string]$raw.pinMode } else { "desktop" }
		colorMode       = if ($raw -and $raw.PSObject.Properties["colorMode"] -and $raw.colorMode -in @("auto", "dark", "light")) { [string]$raw.colorMode } else { "auto" }
		scale           = if ($raw -and $raw.PSObject.Properties["scale"] -and [double]$raw.scale -ge 0.8 -and [double]$raw.scale -le 2.5) { [double]$raw.scale } else { 1.4 }
		opacity         = if ($raw -and $raw.PSObject.Properties["opacity"] -and [double]$raw.opacity -ge 0.4 -and [double]$raw.opacity -le 1.0) { [double]$raw.opacity } else { 0.86 }
		intervalSeconds = if ($raw -and $raw.PSObject.Properties["intervalSeconds"] -and [int]$raw.intervalSeconds -ge 15) { [int]$raw.intervalSeconds } else { 60 }
		locked          = if ($raw -and $raw.PSObject.Properties["locked"]) { [bool]$raw.locked } else { $false }
	}
}

function Save-DockState {
	param([hashtable]$State)
	try {
		$json = ($State | ConvertTo-Json -Depth 3)
		[System.IO.File]::WriteAllText($DockStatePath, $json + "`n", [System.Text.UTF8Encoding]::new($false))
	} catch {
		# Non-fatal persistence failure
	}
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
			return $target.ToString("ddd MMM d, HH:mm")
		}
		return $target.ToString("ddd HH:mm")
	} catch {
		return ""
	}
}

function Get-DefaultPortraitDips {
	param([System.Windows.Window]$Win)
	$source = [System.Windows.PresentationSource]::FromVisual($Win)
	$scaleX = if ($source -and $source.CompositionTarget) { $source.CompositionTarget.TransformToDevice.M11 } else { 1.0 }
	$scaleY = if ($source -and $source.CompositionTarget) { $source.CompositionTarget.TransformToDevice.M22 } else { 1.0 }
	$winDipW = if ($Win.ActualWidth -gt 0) { $Win.ActualWidth } else { 280.0 * $script:DockState.scale }
	$screens = [System.Windows.Forms.Screen]::AllScreens
	$target = $screens | Where-Object { $_.Bounds.Height -gt $_.Bounds.Width } | Select-Object -First 1
	if (-not $target) {
		$target = [System.Windows.Forms.Screen]::PrimaryScreen
	}
	$work = $target.WorkingArea
	# Top-right corner of the portrait monitor with 24px breathing room, converted to WPF DIPs.
	return @{
		left = [Math]::Round(($work.Right - ($winDipW * $scaleX) - 24) / $scaleX, 1)
		top  = [Math]::Round(($work.Top + 24) / $scaleY, 1)
	}
}

# Pure ASCII helpers for Unicode punctuation (PowerShell 5.1 reads BOM-less .ps1 as ANSI).
$ChEllipsis = [string][char]0x2026
$ChMidDot   = [string][char]0x00B7
$ChCross    = [string][char]0x2715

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
            Width="260"
            Margin="10"
            CornerRadius="14"
            BorderThickness="1">
        <Border.LayoutTransform>
            <ScaleTransform x:Name="DockScale" ScaleX="1.4" ScaleY="1.4"/>
        </Border.LayoutTransform>
        <Border.Effect>
            <DropShadowEffect x:Name="OuterShadow" BlurRadius="18" ShadowDepth="4" Opacity="0.45" Color="#000000"/>
        </Border.Effect>
        <StackPanel>
            <!-- Header bar -->
            <Border x:Name="HeaderBar"
                    Padding="13,9,13,8"
                    BorderThickness="0,0,0,1"
                    Background="Transparent">
                <Grid>
                    <Grid.ColumnDefinitions>
                        <ColumnDefinition Width="*"/>
                        <ColumnDefinition Width="Auto"/>
                    </Grid.ColumnDefinitions>
                    <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
                        <!-- Native vector gauge wordmark -->
                        <StackPanel Orientation="Horizontal" VerticalAlignment="Bottom" Margin="0,0,7,2">
                            <Border x:Name="LogoBar1" Width="3" Height="4" CornerRadius="1" VerticalAlignment="Bottom" Margin="0,0,1.5,0"/>
                            <Border x:Name="LogoBar2" Width="3" Height="7" CornerRadius="1" VerticalAlignment="Bottom" Margin="0,0,1.5,0"/>
                            <Border x:Name="LogoBar3" Width="3" Height="10" CornerRadius="1" VerticalAlignment="Bottom" Margin="0,0,1.5,0"/>
                            <Border x:Name="LogoBar4" Width="3" Height="13" CornerRadius="1" VerticalAlignment="Bottom"/>
                        </StackPanel>
                        <TextBlock x:Name="WordmarkQuota" Text="quota" FontFamily="Segoe UI Semibold" FontSize="12.5" VerticalAlignment="Center"/>
                        <TextBlock x:Name="WordmarkMeter" Text="meter" FontFamily="Segoe UI Bold" FontSize="12.5" VerticalAlignment="Center"/>
                    </StackPanel>
                    <StackPanel Grid.Column="1" Orientation="Horizontal" VerticalAlignment="Center">
                        <Ellipse x:Name="StatusDot" Width="6" Height="6" VerticalAlignment="Center" Margin="0,1,5,0"/>
                        <TextBlock x:Name="StatusText" Text="..." FontFamily="Consolas" FontSize="11" VerticalAlignment="Center"/>
                    </StackPanel>
                </Grid>
            </Border>

            <!-- Dynamic account rows -->
            <StackPanel x:Name="AccountsPanel"/>
        </StackPanel>
    </Border>
</Window>
"@

$reader = New-Object System.Xml.XmlNodeReader $xaml
$window = [Windows.Markup.XamlReader]::Load($reader)

$OuterShell    = $window.FindName("OuterShell")
$OuterShadow   = $window.FindName("OuterShadow")
$DockScale     = $window.FindName("DockScale")
$HeaderBar     = $window.FindName("HeaderBar")
$LogoBar1      = $window.FindName("LogoBar1")
$LogoBar2      = $window.FindName("LogoBar2")
$LogoBar3      = $window.FindName("LogoBar3")
$LogoBar4      = $window.FindName("LogoBar4")
$WordmarkQuota = $window.FindName("WordmarkQuota")
$WordmarkMeter = $window.FindName("WordmarkMeter")
$StatusDot     = $window.FindName("StatusDot")
$StatusText    = $window.FindName("StatusText")
$AccountsPanel = $window.FindName("AccountsPanel")

$script:DockState = Get-DockState
$script:QmSettings = Get-QmSettings
$script:LastSnapshot = $null
$script:LastUpdated = $null
$script:LastError = $null
$script:IsFetching = $false
$script:Hwnd = [IntPtr]::Zero
$script:ActiveProcess = $null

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

function Apply-ThemeChrome {
	$isLight = Test-UseLightAppearance
	$theme = if ($isLight) { $LightTheme } else { $Themes[$script:QmSettings.theme] }
	if (-not $theme) { $theme = $Themes["catppuccin"] }
	if ($DockScale) {
		$DockScale.ScaleX = $script:DockState.scale
		$DockScale.ScaleY = $script:DockState.scale
	}
	$bgAlpha = [byte][Math]::Round([Math]::Max(0.4, [Math]::Min(1.0, $script:DockState.opacity)) * 255)
	$OuterShell.Background = ConvertTo-Brush $theme.panel $bgAlpha
	$OuterShell.BorderBrush = ConvertTo-Brush $theme.border $(if ($isLight) { 200 } else { 210 })
	if ($OuterShadow) { $OuterShadow.Opacity = if ($isLight) { 0.18 } else { 0.45 } }
	$HeaderBar.BorderBrush = ConvertTo-Brush $theme.border $(if ($isLight) { 145 } else { 150 })
	$LogoBar1.Background = ConvertTo-Brush $theme.faint
	$LogoBar2.Background = ConvertTo-Brush $theme.muted
	$LogoBar3.Background = ConvertTo-Brush $theme.warn
	$LogoBar4.Background = ConvertTo-Brush $theme.brand
	$WordmarkQuota.Foreground = ConvertTo-Brush $theme.fg
	$WordmarkMeter.Foreground = ConvertTo-Brush $theme.brand
	$StatusText.Foreground = ConvertTo-Brush $theme.faint
	if ($script:IsFetching) {
		$StatusDot.Fill = ConvertTo-Brush $theme.info
	} elseif ($script:LastError) {
		$StatusDot.Fill = ConvertTo-Brush $theme.bad
	} else {
		$StatusDot.Fill = ConvertTo-Brush $theme.good
	}
	return $theme
}

function Render-Accounts {
	$theme = Apply-ThemeChrome
	$AccountsPanel.Children.Clear()

	if ($script:IsFetching) {
		$StatusText.Text = "sync"
	} else {
		$sec = $script:DockState.intervalSeconds
		$StatusText.Text = if ($sec -ge 60 -and ($sec % 60 -eq 0)) { "$([int]($sec / 60))m" } else { "${sec}s" }
	}
	$updatedNote = if ($script:LastUpdated) { "Updated $($script:LastUpdated.ToString('HH:mm:ss'))" } else { "Starting$ChEllipsis" }
	$HeaderBar.ToolTip = "$updatedNote  $ChMidDot  Double-click to refresh  $ChMidDot  Right-click for menu"

	if (-not $script:LastSnapshot) {
		$msg = New-Object System.Windows.Controls.TextBlock
		$msg.Text = if ($script:LastError) { $script:LastError } else { "Loading quotas$ChEllipsis" }
		$msg.Foreground = ConvertTo-Brush $(if ($script:LastError) { $theme.bad } else { $theme.muted })
		$msg.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
		$msg.FontSize = 12
		$msg.Margin = New-Object System.Windows.Thickness(13, 12, 13, 13)
		$msg.TextWrapping = "Wrap"
		$AccountsPanel.Children.Add($msg) | Out-Null
		return
	}

	# Build visible account cards respecting hiddenProviders, hiddenAccounts, planOverrides, cardTitle, sortBy.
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
		$empty = New-Object System.Windows.Controls.TextBlock
		$empty.Text = "No visible accounts"
		$empty.Foreground = ConvertTo-Brush $theme.muted
		$empty.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
		$empty.FontSize = 12
		$empty.Margin = New-Object System.Windows.Thickness(13, 12, 13, 13)
		$AccountsPanel.Children.Add($empty) | Out-Null
		return
	}

	$ordered = switch ($s.sortBy) {
		"label" { $cards | Sort-Object { $_.label.ToLower() }, key }
		"usage" { $cards | Sort-Object lowestRem, key }
		"reset" { $cards | Sort-Object soonestMs, key }
		default { $cards }
	}

	$dividerBrush = ConvertTo-Brush $theme.border 130
	$fgBrush      = ConvertTo-Brush $theme.fg
	$mutedBrush   = ConvertTo-Brush $theme.muted
	$faintBrush   = ConvertTo-Brush $theme.faint
	$trackBrush   = ConvertTo-Brush $theme.track 185
	$warnBrush    = ConvertTo-Brush $theme.warn
	$badBrush     = ConvertTo-Brush $theme.bad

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

		# Card title row: glowing dot + Provider + Title + subtle email hint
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
				$rem = if ($null -ne $w.percentRemaining) { [Math]::Max(0.0, [Math]::Min(100.0, [double]$w.percentRemaining)) } else { 0.0 }
				$used = [Math]::Max(0.0, [Math]::Min(100.0, 100.0 - $rem))
				$shownPct = if ($s.percentMode -eq "remaining") { [int][Math]::Round($rem) } else { [int][Math]::Round($used) }
				$fillPct = if ($s.percentMode -eq "remaining") { $rem } else { $used }

				$barBrush = if ($rem -le 10) { $badBrush } elseif ($rem -le 25) { $warnBrush } else { $accentBrush }
				$pctBrush = if ($rem -le 10) { $badBrush } elseif ($rem -le 25) { $warnBrush } else { $fgBrush }

				$rowGrid = New-Object System.Windows.Controls.Grid
				if ($wIdx -gt 0) { $rowGrid.Margin = New-Object System.Windows.Thickness(0, 5, 0, 0) }
				$countdown = Format-Countdown ([string]$w.resetsAt)
				$clockStr  = Format-ResetClock ([string]$w.resetsAt)
				if ($clockStr) {
					$rowGrid.ToolTip = "$($w.label): ${shownPct}% $($s.percentMode)  $ChMidDot  Resets in $countdown ($clockStr)"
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
				$lbl.Text = [string]$w.label
				$lbl.Foreground = $mutedBrush
				$lbl.FontFamily = New-Object System.Windows.Media.FontFamily "Segoe UI"
				$lbl.FontSize = 11.5
				$lbl.VerticalAlignment = "Center"
				$lbl.TextTrimming = "CharacterEllipsis"
				$rowGrid.Children.Add($lbl) | Out-Null

				# Pill progress bar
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

				$stack.Children.Add($rowGrid) | Out-Null
				$wIdx++
			}
		}

		$section.Child = $stack
		$AccountsPanel.Children.Add($section) | Out-Null
		$idx++
	}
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
	Render-Accounts
})

function Start-QuotaRefresh {
	if ($script:IsFetching) { return }
	$script:IsFetching = $true
	$script:QmSettings = Get-QmSettings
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

# Right-click context menu.
function Build-ContextMenu {
	$menu = New-Object System.Windows.Controls.ContextMenu

	$miRefresh = New-Object System.Windows.Controls.MenuItem
	$miRefresh.Header = "Refresh now"
	$miRefresh.Add_Click({ Start-QuotaRefresh })
	$menu.Items.Add($miRefresh) | Out-Null

	$menu.Items.Add((New-Object System.Windows.Controls.Separator)) | Out-Null

	# Appearance submenu (follow Windows Light/Dark, or force Dark/Light)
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

	# Size / scale submenu (crisp vector scaling for high-DPI / portrait displays)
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

	# Opacity submenu
	$miOpacity = New-Object System.Windows.Controls.MenuItem
	$miOpacity.Header = "Glass opacity"
	foreach ($pct in @(70, 80, 86, 94, 100)) {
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
		$pos = Get-DefaultPortraitDips $window
		$window.Left = $pos.left
		$window.Top = $pos.top
		$script:DockState.left = $pos.left
		$script:DockState.top = $pos.top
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

# Drag to move anywhere (unless locked); double-click header to refresh.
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
		try {
			$window.DragMove()
			$script:DockState.left = [Math]::Round($window.Left, 1)
			$script:DockState.top = [Math]::Round($window.Top, 1)
			Save-DockState $script:DockState
			if ($script:DockState.pinMode -eq "desktop") {
				[QuotaDockNative]::PinToBottom($script:Hwnd)
			}
		} catch {}
	}
})

# Initial window positioning + Win32 desktop pinning hook.
$window.Add_SourceInitialized({
	$helper = New-Object System.Windows.Interop.WindowInteropHelper($window)
	$script:Hwnd = $helper.Handle
	[QuotaDockNative]::MakeToolWindow($script:Hwnd)

	if ($null -ne $script:DockState.left -and $null -ne $script:DockState.top) {
		$window.Left = $script:DockState.left
		$window.Top = $script:DockState.top
	} else {
		$pos = Get-DefaultPortraitDips $window
		$window.Left = $pos.left
		$window.Top  = $pos.top
		$script:DockState.left = $window.Left
		$script:DockState.top  = $window.Top
		Save-DockState $script:DockState
	}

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
