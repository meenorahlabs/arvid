# Plan-only tests with a mocked azurerm provider: no credentials, nothing real.
# Run: terraform -chdir=infra/azure/resources init -backend=false
#      terraform -chdir=infra/azure/resources test

mock_provider "azurerm" {}

# The resource group exists already (the admin part made it). A mock would
# return random strings for its id and location, so give them sensible values.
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

run "plans_with_the_required_inputs" {
  command = plan

  assert {
    condition     = azurerm_storage_account.meetings.name == "acmearvidmeetings"
    error_message = "The storage name should be derived from the company."
  }
  assert {
    condition     = azurerm_consumption_budget_resource_group.arvid.amount == 200
    error_message = "The budget is always created."
  }
}

run "storage_account_has_keys_off_and_is_private" {
  command = plan

  assert {
    condition     = azurerm_storage_account.meetings.shared_access_key_enabled == false
    error_message = "Shared keys must be off."
  }
  assert {
    condition     = azurerm_storage_account.meetings.default_to_oauth_authentication == true
    error_message = "Entra must be the default sign-in."
  }
  assert {
    condition     = azurerm_storage_account.meetings.allow_nested_items_to_be_public == false
    error_message = "No public blobs."
  }
  assert {
    condition     = azurerm_storage_account.meetings.https_traffic_only_enabled == true && azurerm_storage_account.meetings.min_tls_version == "TLS1_2"
    error_message = "HTTPS only, TLS 1.2."
  }
  assert {
    condition     = azurerm_storage_account.meetings.account_kind == "StorageV2" && azurerm_storage_account.meetings.location == "swedencentral"
    error_message = "StorageV2 in the input location."
  }
  assert {
    condition     = azurerm_storage_account.meetings.blob_properties[0].delete_retention_policy[0].days == 30 && azurerm_storage_account.meetings.blob_properties[0].container_delete_retention_policy[0].days == 30
    error_message = "Blob and container soft delete are 30 days."
  }
  assert {
    condition     = azurerm_storage_account.meetings.blob_properties[0].versioning_enabled != true
    error_message = "Versioning stays off: with it on, any member could bring back a deleted file by copying an old version."
  }
}

run "container_is_private" {
  command = plan

  assert {
    condition     = azurerm_storage_container.meetings.name == "meetings" && azurerm_storage_container.meetings.container_access_type == "private"
    error_message = "The container is private and named meetings."
  }
}

run "ai_role_keeps_principal_type_group" {
  command = plan

  assert {
    condition     = one(azurerm_role_assignment.group_ai_user[*]).principal_type == "Group"
    error_message = "The AI role is for a Group."
  }
}

# Not asserted here: the container's storage_account_id and the diagnostic
# setting's target ("<account id>/blobServices/default"). Both are built from the
# account's id, which a mock plan leaves unknown. validate checks the arguments;
# the live run checks the rest.
run "blob_service_logs_go_to_the_workspace" {
  command = plan

  assert {
    condition     = toset([for l in azurerm_monitor_diagnostic_setting.meetings.enabled_log : l.category]) == toset(["StorageRead", "StorageWrite", "StorageDelete"])
    error_message = "Read, write and delete are logged."
  }
}

run "the_lock_is_on_by_default" {
  command = plan

  assert {
    condition     = length(azurerm_management_lock.arvid) == 1
    error_message = "The lock is on by default."
  }
}

run "a_hyphenated_company_derives_a_valid_name" {
  command = plan

  variables {
    company = "acme-co"
  }

  assert {
    condition     = azurerm_storage_account.meetings.name == "acmecoarvidmeetings"
    error_message = "Hyphens are dropped from the derived name."
  }
}

run "a_given_storage_name_is_used" {
  command = plan

  variables {
    storage_account_name = "acmemeetings"
  }

  assert {
    condition     = azurerm_storage_account.meetings.name == "acmemeetings"
    error_message = "A given name wins."
  }
}

run "a_derived_name_that_is_too_long_is_refused" {
  command = plan

  variables {
    company = "acme-very-long-company"
  }

  expect_failures = [azurerm_storage_account.meetings]
}

run "an_invalid_given_storage_name_is_refused" {
  command = plan

  variables {
    storage_account_name = "Acme-Meetings"
  }

  expect_failures = [var.storage_account_name]
}

run "a_zero_budget_is_refused" {
  command = plan

  variables {
    budget_amount = 0
  }

  expect_failures = [var.budget_amount]
}

run "a_negative_budget_is_refused" {
  command = plan

  variables {
    budget_amount = -5
  }

  expect_failures = [var.budget_amount]
}

run "a_fractional_budget_is_refused" {
  command = plan

  variables {
    budget_amount = 10.5
  }

  expect_failures = [var.budget_amount]
}

run "no_budget_emails_is_refused" {
  command = plan

  variables {
    budget_emails = []
  }

  expect_failures = [var.budget_emails]
}

run "ai_json_has_team_meetings_and_no_meeting_storage" {
  command = plan

  assert {
    condition = output.ai_json == jsonencode({
      vendor = "azure"
      azure = {
        endpoint    = "https://acme-arvid-ai.services.ai.azure.com"
        region      = "swedencentral"
        scope       = "https://cognitiveservices.azure.com/.default"
        deployments = { chat = "gpt-5.6-terra" }
        voiceLive = {
          endpoint   = "wss://acme-arvid-ai.services.ai.azure.com/voice-live/realtime"
          phraseList = []
        }
      }
      signIn       = { provider = "microsoft", domain = "example.com" }
      teamMeetings = true
    })
    error_message = "ai_json keeps its shape, prints no meetingStorage, and carries \"teamMeetings\": true as a JSON boolean."
  }
}

run "ai_json_without_a_chat_model_and_with_a_phrase_list" {
  command = plan

  variables {
    deploy_chat_model = false
    phrase_list       = ["Acme", "Arvid"]
  }

  assert {
    condition = output.ai_json == jsonencode({
      vendor = "azure"
      azure = {
        endpoint    = "https://acme-arvid-ai.services.ai.azure.com"
        region      = "swedencentral"
        scope       = "https://cognitiveservices.azure.com/.default"
        deployments = {}
        voiceLive = {
          endpoint   = "wss://acme-arvid-ai.services.ai.azure.com/voice-live/realtime"
          phraseList = ["Acme", "Arvid"]
        }
      }
      signIn       = { provider = "microsoft", domain = "example.com" }
      teamMeetings = true
    })
    error_message = "Without the chat model deployments is empty; the phrase list is printed; teamMeetings is true."
  }
}
