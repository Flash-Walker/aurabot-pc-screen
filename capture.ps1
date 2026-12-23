param(
  [Parameter(Mandatory = $true)][string]$OutDir,
  [int]$MaxSmall = 1280,
  [int]$MaxDetail = 2000
)

$ErrorActionPreference = 'Stop'

try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class Win32Screen {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool CloseDesktop(IntPtr hDesktop);
}
"@ -ErrorAction SilentlyContinue

  try { [Win32Screen]::SetProcessDPIAware() | Out-Null } catch { }

  $locked = $false
  try {
    $h = [Win32Screen]::OpenInputDesktop(0, $false, 1)
    if ($h -eq [IntPtr]::Zero) { $locked = $true }
    else { [Win32Screen]::CloseDesktop($h) | Out-Null }
  } catch { }

  if ($locked) {
    [pscustomobject]@{ ok = $true; locked = $true; monitors = @() } | ConvertTo-Json -Depth 6 -Compress
    exit 0
  }

  New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

  function Save-Jpeg([System.Drawing.Bitmap]$src, [string]$path, [int]$maxEdge) {
    $w = $src.Width; $h = $src.Height
    $scale = [Math]::Min(1.0, [Math]::Min($maxEdge / [double]$w, $maxEdge / [double]$h))
    if ($scale -lt 0.999) {
      $nw = [Math]::Max(1, [int][Math]::Round($w * $scale))
      $nh = [Math]::Max(1, [int][Math]::Round($h * $scale))
      $dst = New-Object System.Drawing.Bitmap -ArgumentList $nw, $nh
      $gr = [System.Drawing.Graphics]::FromImage($dst)
      $gr.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $gr.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $gr.DrawImage($src, 0, 0, $nw, $nh)
      $gr.Dispose()
      $dst.Save($path, [System.Drawing.Imaging.ImageFormat]::Jpeg)
      $dst.Dispose()
    } else {
      $src.Save($path, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    }
  }

  $screens = [System.Windows.Forms.Screen]::AllScreens | Sort-Object @{ Expression = { if ($_.Primary) { 0 } else { 1 } } }, DeviceName
  $monitors = @()
  $allBlack = $true
  $i = 0
  foreach ($s in $screens) {
    $i++
    $b = $s.Bounds
    if ($b.Width -le 0 -or $b.Height -le 0) { continue }
    $bmp = New-Object System.Drawing.Bitmap -ArgumentList ([int]$b.Width), ([int]$b.Height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $g.CopyFromScreen([int]$b.X, [int]$b.Y, 0, 0, (New-Object System.Drawing.Size -ArgumentList ([int]$b.Width), ([int]$b.Height)))
    } finally {
      $g.Dispose()
    }

    $stepX = [Math]::Max(1, [int]($b.Width / 20))
    $stepY = [Math]::Max(1, [int]($b.Height / 20))
    for ($x = 0; $x -lt $b.Width -and $allBlack; $x += $stepX) {
      for ($y = 0; $y -lt $b.Height; $y += $stepY) {
        $c = $bmp.GetPixel($x, $y)
        if ($c.R -ne 0 -or $c.G -ne 0 -or $c.B -ne 0) { $allBlack = $false; break }
      }
    }

    $safe = 'display' + $i
    $small = Join-Path $OutDir ($safe + '-small.jpg')
    $detail = Join-Path $OutDir ($safe + '-detail.jpg')
    Save-Jpeg $bmp $small $MaxSmall
    Save-Jpeg $bmp $detail $MaxDetail
    $bmp.Dispose()

    $monitors += [pscustomobject]@{
      name = $s.DeviceName
      primary = [bool]$s.Primary
      width = [int]$b.Width
      height = [int]$b.Height
      small = $small
      detail = $detail
    }
  }

  if ($monitors.Count -eq 0) {
    [pscustomobject]@{ ok = $false; locked = $false; error = 'no monitors found' } | ConvertTo-Json -Depth 4 -Compress
    exit 0
  }

  if ($allBlack) {
    [pscustomobject]@{ ok = $true; locked = $true; monitors = @() } | ConvertTo-Json -Depth 6 -Compress
    exit 0
  }

  [pscustomobject]@{ ok = $true; locked = $false; monitors = $monitors } | ConvertTo-Json -Depth 6 -Compress
} catch {
  [pscustomobject]@{ ok = $false; locked = $false; error = $_.Exception.Message } | ConvertTo-Json -Depth 3 -Compress
}
