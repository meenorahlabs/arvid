# The ai switch of the resource-group part. ai = false is for a company whose
# people use Arvid accounts: no AI is made, the meeting storage is.
# Plan-only tests with a mocked azurerm provider: no credentials, nothing real.
# These tests are run with Terraform 1.17.3; Terraform 1.5 cannot run them.

mock_provider "azurerm" {}

override_data {
  target = data.azurerm_resource_group.arvid
  values = {
    id       = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/acme-arvid"
    name     = "acme-arvid"
    location = "swedencentral"
  }
}

variables {
  subscription_id     = "00000000-0000-0000-0000-000000000000"
  resource_group_name = "acme-arvid"
  group_object_id     = "11111111-1111-1111-1111-111111111111"
  org_domain          = "example.com"
  company             = "acme"
  budget_amount       = 200
  budget_emails       = ["it@example.com"]
  app_client_id       = "33333333-3333-3333-3333-333333333333"
}

run "with_ai_off_no_ai_is_made" {
  command = plan

  variables {
    ai = false
  }

  assert {
    condition     = length(azurerm_cognitive_account.ai[*]) == 0
    error_message = "No AI resource with ai = false."
  }
  assert {
    condition     = length(azurerm_cognitive_deployment.chat[*]) == 0
    error_message = "No chat deployment with ai = false, even with deploy_chat_model left at true."
  }
  assert {
    condition     = length(azurerm_role_assignment.group_ai_user[*]) == 0
    error_message = "No AI role with ai = false."
  }
  assert {
    condition     = length(azurerm_monitor_diagnostic_setting.ai[*]) == 0
    error_message = "No AI usage log with ai = false."
  }
  assert {
    condition     = output.ai_json == null
    error_message = "No ai.json with ai = false: there is no AI to name."
  }
  assert {
    condition     = !strcontains(azurerm_management_lock.arvid[0].notes, "AI")
    error_message = "With ai = false the lock's note names no AI."
  }
}

run "with_ai_off_the_storage_log_budget_and_lock_stay" {
  command = plan

  variables {
    ai = false
  }

  assert {
    condition     = azurerm_storage_account.meetings.name == "acmearvidmeetings" && azurerm_storage_container.meetings.name == "meetings"
    error_message = "The meeting storage is made with ai = false."
  }
  assert {
    condition     = toset([for l in azurerm_monitor_diagnostic_setting.meetings.enabled_log : l.category]) == toset(["StorageRead", "StorageWrite", "StorageDelete"])
    error_message = "The storage log is made with ai = false."
  }
  assert {
    condition     = azurerm_log_analytics_workspace.arvid.name == "acme-arvid-logs"
    error_message = "The workspace that holds the storage log is made with ai = false."
  }
  assert {
    condition     = azurerm_consumption_budget_resource_group.arvid.amount == 200
    error_message = "The budget is made with ai = false."
  }
  assert {
    condition     = length(azurerm_management_lock.arvid) == 1
    error_message = "The lock is made with ai = false."
  }
}

run "with_ai_on_the_ai_is_made" {
  command = plan

  variables {
    ai = true
  }

  assert {
    condition     = length(azurerm_cognitive_account.ai[*]) == 1 && length(azurerm_cognitive_deployment.chat[*]) == 1
    error_message = "ai = true makes the AI resource and its chat deployment."
  }
  assert {
    condition     = length(azurerm_role_assignment.group_ai_user[*]) == 1 && length(azurerm_monitor_diagnostic_setting.ai[*]) == 1
    error_message = "ai = true makes the AI role and the AI usage log."
  }
  assert {
    condition     = output.ai_json != null
    error_message = "ai = true prints ai.json."
  }
}

run "with_ai_not_set_the_ai_is_made" {
  command = plan

  assert {
    condition     = length(azurerm_cognitive_account.ai[*]) == 1 && length(azurerm_role_assignment.group_ai_user[*]) == 1
    error_message = "ai defaults to true."
  }
  assert {
    condition     = output.ai_json != null
    error_message = "ai defaults to true: ai.json is printed."
  }
}
