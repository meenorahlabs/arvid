locals {
  endpoint = var.ai ? "https://${azurerm_cognitive_account.ai[0].custom_subdomain_name}.services.ai.azure.com" : null

  ai_json = var.ai ? {
    vendor = "azure"
    azure = {
      endpoint = local.endpoint
      region   = var.location
      scope    = "https://cognitiveservices.azure.com/.default"
      deployments = var.deploy_chat_model ? {
        chat = azurerm_cognitive_deployment.chat[0].name
      } : {}
      voiceLive = {
        endpoint   = "wss://${azurerm_cognitive_account.ai[0].custom_subdomain_name}.services.ai.azure.com/voice-live/realtime"
        phraseList = var.phrase_list
      }
    }
    signIn = {
      provider = "microsoft"
      domain   = var.org_domain
    }
    teamMeetings = true
  } : null

  team_json = {
    team = {
      vendor      = "azure"
      account     = azurerm_storage_account.meetings.name
      container   = azurerm_storage_container.meetings.name
      tenantId    = data.azurerm_client_config.current.tenant_id
      clientId    = var.app_client_id
      newMeetings = var.new_meetings
    }
  }

  # The same values as team_json, as the parts of a link, the kind of storage first.
  team_link = format(
    "arvid://connect-team?vendor=%s&account=%s&container=%s&tenantId=%s&clientId=%s&newMeetings=%s",
    local.team_json.team.vendor,
    local.team_json.team.account,
    local.team_json.team.container,
    local.team_json.team.tenantId,
    local.team_json.team.clientId,
    local.team_json.team.newMeetings,
  )

  # The files to save and send, then the step that follows them.
  next_steps_files = join("\n", concat(
    [
      "  1. Save the team file, and send it to the people who use Arvid. They import it in Settings, Team meetings, \"Connect team storage…\":",
      "       terraform output -raw team_json > team.json",
    ],
    var.ai ? [
      "  2. Save ai.json too, and send it with oauth-clients.json (from the admin part). They import both in Settings, Account, \"Import setup files…\":",
      "       terraform output -raw ai_json > ai.json",
    ] : [],
  ))
  next_steps_people = var.ai ? "3." : "2."
}

output "team_json" {
  description = "The content of Arvid's team.json: where the team's meetings are kept and which sign-in app reaches them. No secret."
  value       = jsonencode(local.team_json)
}

output "team_link" {
  description = "The team link for Arvid's Paste link box, with the same values as team_json. No secret."
  value       = local.team_link
}

output "ai_json" {
  description = "The content of Arvid's ai.json. Empty with ai = false."
  value       = var.ai ? jsonencode(local.ai_json) : null
}

output "usage_query" {
  description = "A Log Analytics query (KQL) for Voice Live use per person per day, plus audio minutes and Azure's estimated cost per day. Paste it in the workspace's Logs page."
  value       = <<-EOT
    let base = AzureDiagnostics
    | where ResourceProvider == "MICROSOFT.COGNITIVESERVICES"
    | where Category == "RequestResponse";
    let people = base
    | where OperationName == "onHandshake"
    | extend objectId = tostring(parse_json(properties_s).objectId)
    | summarize sessions = count() by day = bin(TimeGenerated, 1d), objectId
    | extend audio_minutes = double(null), estimated_cost = double(null);
    let totals = base
    | where OperationName == "VoiceLive_SessionDone"
    | extend p = parse_json(properties_s)
    | summarize sessions = count(), audio_minutes = round(sum(todouble(p.input_audio_ms)) / 60000, 1), estimated_cost = sum(todouble(p.voice_live_cost_amount)) by day = bin(TimeGenerated, 1d)
    | extend objectId = "(all people, from VoiceLive_SessionDone)";
    union people, totals
    | order by day desc, objectId asc
  EOT
}

output "next_steps" {
  description = "What to do after the script. The README has the details."
  value       = <<-EOT
    Still to do:
    ${local.next_steps_files}
      ${local.next_steps_people} Add people to the Arvid users group (object id ${var.group_object_id}) in Entra. Adding a person needs no run of this script.
    ${var.ai ? "AI resource: ${local.endpoint}\n" : ""}Meeting storage: https://${azurerm_storage_account.meetings.name}.blob.core.windows.net/${azurerm_storage_container.meetings.name}/
  EOT
}
