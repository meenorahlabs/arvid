output "ai_json" {
  description = "The content of Arvid's ai.json."
  value = jsonencode({
    vendor = "google"
    google = { project = local.project_id, location = var.location }
    signIn = { provider = "google", domain = local.sign_in_domain }
  })
}

output "next_steps" {
  description = "What the script cannot do. The README has the details."
  value       = <<-EOT
    Still to do in the Google Cloud console (Google Auth Platform):
      1. Get started: App name "Arvid", Audience Internal, then Finish.
      2. Data Access: add the five scopes: openid, email, profile,
         https://www.googleapis.com/auth/calendar.readonly,
         https://www.googleapis.com/auth/cloud-platform
      3. Clients: a Desktop app named "Arvid". Download the JSON.
    Then give Arvid the client (oauth-clients.json, README section 3) and ai.json (README section 5).
    Project: ${local.project_id}
  EOT
}
