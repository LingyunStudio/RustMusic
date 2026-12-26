# Regenerate the native alpha masks from the same SVGs used in the web preview.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore,PresentationFramework,WindowsBase
$root = Split-Path -Parent $PSScriptRoot
$names = @('a-all', 'a-one', 'shuffle-cross')
$visual = [Windows.Media.DrawingVisual]::new()
$dc = $visual.RenderOpen()
$pen = [Windows.Media.Pen]::new([Windows.Media.Brushes]::White, 2)
$pen.StartLineCap = $pen.EndLineCap = $pen.LineJoin = 'Round'
for ($i = 0; $i -lt $names.Count; $i++) {
    $path = Join-Path $root "docs/images/lyrics-modes/$($names[$i]).svg"
    [xml]$svg = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
    $dc.PushTransform([Windows.Media.TranslateTransform]::new(96 * $i, 0))
    $dc.PushTransform([Windows.Media.ScaleTransform]::new(4, 4))
    $dc.DrawGeometry($null, $pen, [Windows.Media.Geometry]::Parse($svg.svg.path.d))
    $dc.Pop()
    $dc.Pop()
}
$dc.Close()
$bitmap = [Windows.Media.Imaging.RenderTargetBitmap]::new(288, 96, 96, 96, [Windows.Media.PixelFormats]::Pbgra32)
$bitmap.Render($visual)
$encoder = [Windows.Media.Imaging.PngBitmapEncoder]::new()
$encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
$stream = [IO.File]::Create((Join-Path $root 'src-tauri/icons/lyrics-modes.png'))
try { $encoder.Save($stream) } finally { $stream.Dispose() }
