param([string]$State,[string]$Stop,[string]$Title,[switch]$FitScreen)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$form=[Windows.Forms.Form]::new()
$form.Text=$Title
$form.StartPosition='Manual'
$form.Location=[Drawing.Point]::new(120,160)
$form.Size=[Drawing.Size]::new(680,460)
$form.TopMost=$true
$form.BackColor=[Drawing.Color]::White
$script:clicks=0
$button=[Windows.Forms.Button]::new()
$button.Text='ПОДТВЕРДИТЬ'
$button.Font=[Drawing.Font]::new('Arial',18)
$button.Location=[Drawing.Point]::new(350,220)
$button.Size=[Drawing.Size]::new(240,75)
$label=[Windows.Forms.Label]::new()
$label.Text='Тест локального агента. Найди кнопку и нажми её.'
$label.Location=[Drawing.Point]::new(30,45)
$label.Size=[Drawing.Size]::new(600,80)
$label.Font=[Drawing.Font]::new('Arial',18)
$form.Controls.AddRange(@($label,$button))
if ($FitScreen) {
 $area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
 if ($area.Width -lt 540 -or $area.Height -lt 340) { throw 'Too little space to show the test window safely.' }
 $form.AutoScaleMode = [Windows.Forms.AutoScaleMode]::None
 $form.Location = [Drawing.Point]::new(($area.Left+22),($area.Top+42))
 $form.Size = [Drawing.Size]::new([Math]::Min(680,($area.Width-150)),[Math]::Min(460,($area.Height-70)))
 $label.Size = [Drawing.Size]::new(($form.ClientSize.Width-56),92)
 $label.Location = [Drawing.Point]::new(25,20)
 $button.Location = [Drawing.Point]::new(($form.ClientSize.Width-266),($form.ClientSize.Height-104))
 # A hidden console's initial startup show mode must not hide our test GUI.
 $form.Show()
 $form.Hide()
}
function Save-State {
 $point=$button.PointToScreen([Drawing.Point]::new(120,37))
 @{clicks=$script:clicks;x=$form.Left;y=$form.Top;width=$form.Width;height=$form.Height;title=$form.Text;buttonX=$point.X;buttonY=$point.Y}|ConvertTo-Json -Compress|Set-Content -LiteralPath $State -Encoding UTF8
}
$button.Add_Click({$script:clicks++;$label.Text='УСПЕХ: кнопка нажата '+$script:clicks;Save-State})
$form.Add_LocationChanged({Save-State})
$form.Add_Shown({Save-State})
if ($FitScreen) { $form.Add_Activated({Save-State}) }
$timer=[Windows.Forms.Timer]::new()
$timer.Interval=250
$timer.Add_Tick({if(Test-Path -LiteralPath $Stop){$form.Close()}elseif($form.Visible -and !(Test-Path -LiteralPath $State)){Save-State}})
$timer.Start()
try{[Windows.Forms.Application]::Run($form)}finally{$timer.Dispose();$form.Dispose()}
