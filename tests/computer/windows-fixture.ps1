param([switch]$Occluder)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
if ($Occluder) {
    $cover = New-Object System.Windows.Forms.Form
    $cover.Text = 'Isolated approval occluder, never capture'
    $cover.StartPosition = 'Manual'
    $cover.Location = New-Object System.Drawing.Point 210, 340
    $cover.Size = New-Object System.Drawing.Size 500, 180
    $cover.BackColor = [System.Drawing.Color]::Magenta
    $cover.Add_Shown({ [Console]::WriteLine((@{pid=$PID;window_id=$cover.Handle.ToInt64()} | ConvertTo-Json -Compress)) })
    [System.Windows.Forms.Application]::Run($cover)
    $cover.Dispose()
    exit
}
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Portal Computer isolated Windows fixture'
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point 160, 120
$form.Size = New-Object System.Drawing.Size 620, 460
$form.BackColor = [System.Drawing.Color]::SteelBlue
$text = New-Object System.Windows.Forms.TextBox
$text.Location = New-Object System.Drawing.Point 25, 25
$text.Width = 400
$text.Text = 'initial-fixture-value'
$form.Controls.Add($text)
$button = New-Object System.Windows.Forms.Button
$button.Text = 'Apply fixture'
$button.Location = New-Object System.Drawing.Point 25, 75
$button.Width = 150
$button.Add_Click({ $text.Text = 'clicked-fixture-value' })
$form.Controls.Add($button)
$disabled = New-Object System.Windows.Forms.Button
$disabled.Text = 'Disabled fixture'
$disabled.Enabled = $false
$disabled.Location = New-Object System.Drawing.Point 200, 75
$disabled.Width = 150
$form.Controls.Add($disabled)
$toggle = New-Object System.Windows.Forms.CheckBox
$toggle.Text = 'Toggle fixture'
$toggle.Location = New-Object System.Drawing.Point 380, 75
$toggle.Width = 150
$form.Controls.Add($toggle)
$combo = New-Object System.Windows.Forms.ComboBox
$combo.AccessibleName = 'Fixture options'
$combo.DropDownStyle = [System.Windows.Forms.ComboBoxStyle]::DropDownList
$combo.Location = New-Object System.Drawing.Point 25, 175
$null = $combo.Items.AddRange(@('Alpha', 'Beta', 'Gamma'))
$combo.SelectedIndex = 0
$form.Controls.Add($combo)
$list = New-Object System.Windows.Forms.ListBox
$list.AccessibleName = 'Fixture list'
$list.Location = New-Object System.Drawing.Point 360, 125
$list.Size = New-Object System.Drawing.Size 180, 100
1..100 | ForEach-Object { $null = $list.Items.Add("Fixture row $_") }
$form.Controls.Add($list)
$secret = New-Object System.Windows.Forms.TextBox
$secret.Text = 'DO_NOT_EXPOSE_WINDOWS_FIXTURE_PASSWORD'
$secret.UseSystemPasswordChar = $true
$secret.Location = New-Object System.Drawing.Point 25, 125
$secret.Width = 400
$form.Controls.Add($secret)
$form.Add_Shown({
    $text.Focus() | Out-Null
    $text.Select($text.TextLength, 0)
    [Console]::WriteLine((@{pid=$PID;window_id=$form.Handle.ToInt64()} | ConvertTo-Json -Compress))
})
[System.Windows.Forms.Application]::Run($form)
$form.Dispose()
