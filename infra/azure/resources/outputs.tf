locals {
  endpoint = "https://${azurerm_cognitive_account.ai.custom_subdomain_name}.services.ai.azure.com"

  ai_json = {
    vendor = "azure"
    azure = {
      endpoint = local.endpoint
      region   = var.location
      scope    = "https://cognitiveservices.azure.com/.default"
      deployments = var.deploy_chat_model ? {
        chat = azurerm_cognitive_deployment.chat[0].name
      } : {}
      voiceLive = {
        endpoint   = "wss://${azurerm_cognitive_account.ai.custom_subdomain_name}.services.ai.azure.com/voice-live/realtime"
        phraseList = var.phrase_list
      }
    }
    signIn = {
      provider = "microsoft"
      domain   = var.org_domain
    }
    meetingStorage = {
      vendor    = "azure"
      account   = azurerm_storage_account.meetings.name
      container = azurerm_storage_container.meetings.name
      audio     = false
    }
  }
}

output "ai_json" {
  description = "The content of Arvid's ai.json."
  value       = jsonencode(local.ai_json)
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
      1. Save the ai.json output to a file, and send it with oauth-clients.json (from the admin part) to the people who use Arvid.
         They import both in Settings, Account, "Import setup files…":
           terraform output -raw ai_json > ai.json
      2. Add people to the Arvid users group (object id ${var.group_object_id}) in Entra. Adding a person needs no run of this script.
    AI resource: ${local.endpoint}
    Meeting storage: https://${azurerm_storage_account.meetings.name}.blob.core.windows.net/${azurerm_storage_container.meetings.name}/
  EOT
}
