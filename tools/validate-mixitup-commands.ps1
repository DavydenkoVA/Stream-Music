param([string]$MixItUpDirectory = "$env:LOCALAPPDATA\MixItUp")
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
# Only deserialize our generated exports. Never execute actions or touch bot settings.
[void][System.Reflection.Assembly]::LoadFrom((Join-Path $MixItUpDirectory 'Newtonsoft.Json.dll'))
$assembly = [System.Reflection.Assembly]::LoadFrom((Join-Path $MixItUpDirectory 'MixItUp.Base.dll'))
$settings = [Newtonsoft.Json.JsonSerializerSettings]::new()
$settings.TypeNameHandling = [Newtonsoft.Json.TypeNameHandling]::Auto
$commandType = $assembly.GetType('MixItUp.Base.Model.Commands.ChatCommandModel', $true)
$allIds = [System.Collections.Generic.HashSet[guid]]::new()
foreach ($name in @('song','skip','request')) {
    $path = Join-Path $projectRoot "imports\mixitup\$name.miucommand"
    $json = Get-Content -LiteralPath $path -Raw
    $command = [Newtonsoft.Json.JsonConvert]::DeserializeObject($json, $commandType, $settings)
    if (-not $command.IncludeExclamation -or -not $command.Triggers.Contains($name)) { throw "Invalid trigger: $name" }
    if (-not $allIds.Add($command.ID)) { throw 'Duplicate command ID' }
    if ($command.Actions.Count -ne 3) { throw "Wrong action count: $name" }
    foreach ($action in @($command.Actions) + @($command.Actions[2].Actions)) { if (-not $allIds.Add($action.ID)) { throw 'Duplicate action ID' } }
    $reset = $command.Actions[0]
    if ($reset.SpecialIdentifierName -ne 'webrequestresult' -or $reset.ReplacementText -ne '__STREAM_MUSIC_NO_RESPONSE__') { throw 'Response sentinel missing' }
    $request = $command.Actions[1]
    if ($request.ResponseType.ToString() -ne 'PlainText') { throw 'Wrong response parser' }
    if ($request.CustomHeaders.ContainsKey('X-Api-Key')) { throw 'Bot commands must not require an API key' }
    if ($name -eq 'song' -and $request.HttpMethod.ToString() -ne 'GET') { throw 'song must use GET' }
    if ($name -ne 'song' -and $request.HttpMethod.ToString() -ne 'POST') { throw 'skip/request must use POST' }
    if ($name -eq 'request') {
        if ($request.Url -ne 'http://127.0.0.1:17845/api/request?user=$userdisplayname' -or $request.RequestBody -ne '$allargs' -or $request.CustomHeaders.ContainsKey('Content-Type')) { throw 'Invalid request mapping for Mix It Up 1.6.x' }
    }
    $conditional = $command.Actions[2]
    if ($conditional.Clauses[0].ComparisionType.ToString() -ne 'NotEquals' -or $conditional.Clauses[0].Value2 -ne $reset.ReplacementText -or $conditional.Actions[0].ChatText -ne '$webrequestresult') { throw 'Invalid empty-response guard' }
    foreach ($action in @($command.Actions) + @($conditional.Actions)) {
        if ($action.GetType().Name -eq 'ConditionalActionModel') {
            # Group editor construction needs the running WPF application. Its clause validator
            # is pure: populate only the clause fields and run that validator plus child validators.
            $clauseType = $assembly.GetType('MixItUp.Base.ViewModel.Actions.ConditionalClauseViewModel', $true)
            foreach ($clause in $action.Clauses) {
                $clauseEditor = [System.Runtime.CompilerServices.RuntimeHelpers]::GetUninitializedObject($clauseType)
                foreach ($field in @('comparisionType','value1','value2','value3')) {
                    $property = $field.Substring(0,1).ToUpperInvariant() + $field.Substring(1)
                    $clauseType.GetField($field, [Reflection.BindingFlags]'Instance,NonPublic').SetValue($clauseEditor, $clause.$property)
                }
                if (-not $clauseType.GetMethod('Validate').Invoke($clauseEditor,@())) { throw "!$name : invalid conditional clause" }
            }
            continue
        }
        $editorName = $action.GetType().Name.Replace('Model','EditorControlViewModel')
        $editorType = $assembly.GetType("MixItUp.Base.ViewModel.Actions.$editorName", $true)
        $editor = [Activator]::CreateInstance($editorType, [object[]]@($action))
        $validationTask = $editorType.GetMethod('Validate').Invoke($editor, @())
        $validation = $validationTask.GetAwaiter().GetResult()
        if (-not $validation.Success) { throw "!$name / $($action.GetType().Name): $($validation.Message)" }
    }
    Write-Output "PASS import deserialization and editor validation in installed Mix It Up: !$name"
}
