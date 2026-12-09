Add-Type -AssemblyName System.Drawing
function CardBox($p){
 $bmp=[System.Drawing.Bitmap]::FromFile($p)
 $rows=@()
 for($y=380;$y -lt 700;$y++){
  $mn=99999;$mx=-1;$cnt=0
  for($x=900;$x -lt 1315;$x++){
    $c=$bmp.GetPixel($x,$y)
    if([Math]::Abs($c.R-232) -le 2 -and [Math]::Abs($c.G-232) -le 2 -and [Math]::Abs($c.B-232) -le 2){$cnt++; if($x -lt $mn){$mn=$x}; if($x -gt $mx){$mx=$x}}
  }
  if($cnt -gt 50){$rows += ,@($y,$mn,$mx)}
 }
 $bmp.Dispose()
 $ys=$rows|%{$_[0]}
 "$p rows=$($rows.Count) y=$($ys[0])..$($ys[-1]) typicalX=$($rows[50][1])..$($rows[50][2])"
}
CardBox (Join-Path (Get-Location).ProviderPath '.screenshots\r4_before_leave_full.png')
CardBox (Join-Path (Get-Location).ProviderPath '.screenshots\r4_reopened2.png')
