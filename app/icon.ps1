# A 256px .ico (PNG inside) made from the logo, centred on the app's background colour.
param($Png, $Ico)
Add-Type -AssemblyName System.Drawing
$src = [Drawing.Image]::FromFile($Png)
$bmp = New-Object Drawing.Bitmap 256, 256
$g = [Drawing.Graphics]::FromImage($bmp)
$g.InterpolationMode = 'HighQualityBicubic'
$g.SmoothingMode = 'AntiAlias'
$path = New-Object Drawing.Drawing2D.GraphicsPath
foreach ($c in @(@(0,0,180), @(152,0,270), @(152,152,0), @(0,152,90))) { $path.AddArc($c[0], $c[1], 104, 104, $c[2], 90) }
$path.CloseFigure()
$g.FillPath((New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(255, 8, 8, 8))), $path)
$scale = [Math]::Min(200 / $src.Width, 200 / $src.Height)
$w = [int]($src.Width * $scale); $h = [int]($src.Height * $scale)
$g.DrawImage($src, [int]((256 - $w) / 2), [int]((256 - $h) / 2), $w, $h)
$ms = New-Object IO.MemoryStream
$bmp.Save($ms, [Drawing.Imaging.ImageFormat]::Png)
$data = $ms.ToArray()
$out = New-Object IO.BinaryWriter ([IO.File]::Create($Ico))
$out.Write([uint16]0); $out.Write([uint16]1); $out.Write([uint16]1)
$out.Write([byte]0); $out.Write([byte]0); $out.Write([byte]0); $out.Write([byte]0)
$out.Write([uint16]1); $out.Write([uint16]32); $out.Write([uint32]$data.Length); $out.Write([uint32]22)
$out.Write($data); $out.Close(); $g.Dispose(); $bmp.Dispose(); $src.Dispose()
