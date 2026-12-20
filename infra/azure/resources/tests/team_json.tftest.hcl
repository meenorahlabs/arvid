# The values of Arvid's team link as JSON (the output team_json, for reading them),
# the settings they are built from, and the setup's next steps, which send the team link.
# Plan-only tests with a mocked azurerm provider: no credentials, nothing real.
# These tests are run with Terraform 1.17.3; Terraform 1.5 cannot run them.
# The JSON is compared as text, so a value of the wrong JSON type (the string
# "team" where a word is wanted is fine; a number or a string "true" where a
# boolean is wanted is not) or an extra key at any level fails.

mock_provider "azurerm" {}

override_data {
  target = data.azurerm_resource_group.arvid
  values = {
    id       = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/acme-arvid"
    name     = "acme-arvid"
    location = "swedencentral"
  }
}

# The directory id comes from the login of whoever runs this part.
override_data {
  target = data.azurerm_client_config.current
  values = {
    tenant_id = "22222222-2222-2222-2222-222222222222"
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

run "new_meetings_refuses_a_word_other_than_team_or_private" {
  command = plan

  variables {
    new_meetings = "Team"
  }

  expect_failures = [var.new_meetings]
}

run "new_meetings_refuses_an_empty_value" {
  command = plan

  variables {
    new_meetings = ""
  }

  expect_failures = [var.new_meetings]
}

run "app_client_id_must_be_a_guid" {
  command = plan

  variables {
    app_client_id = "arvid-team"
  }

  expect_failures = [var.app_client_id]
}

run "team_json_is_the_team_file_with_team_by_default" {
  command = plan

  assert {
    condition = output.team_json == jsonencode({
      team = {
        vendor      = "azure"
        account     = "acmearvidmeetings"
        container   = "meetings"
        tenantId    = "22222222-2222-2222-2222-222222222222"
        clientId    = "33333333-3333-3333-3333-333333333333"
        newMeetings = "team"
      }
    })
    error_message = "team_json is exactly the team file: vendor, account, container, tenantId, clientId and newMeetings, nothing else; new_meetings not set is team."
  }
}

run "team_json_with_new_meetings_team" {
  command = plan

  variables {
    new_meetings = "team"
  }

  assert {
    condition     = jsondecode(output.team_json).team.newMeetings == "team"
    error_message = "new_meetings = \"team\" prints newMeetings team."
  }
}

run "team_json_with_new_meetings_private" {
  command = plan

  variables {
    new_meetings = "private"
  }

  assert {
    condition = output.team_json == jsonencode({
      team = {
        vendor      = "azure"
        account     = "acmearvidmeetings"
        container   = "meetings"
        tenantId    = "22222222-2222-2222-2222-222222222222"
        clientId    = "33333333-3333-3333-3333-333333333333"
        newMeetings = "private"
      }
    })
    error_message = "new_meetings = \"private\" prints newMeetings private, and nothing else changes."
  }
}

run "team_json_is_printed_with_ai_off" {
  command = plan

  variables {
    ai = false
  }

  assert {
    condition = output.team_json == jsonencode({
      team = {
        vendor      = "azure"
        account     = "acmearvidmeetings"
        container   = "meetings"
        tenantId    = "22222222-2222-2222-2222-222222222222"
        clientId    = "33333333-3333-3333-3333-333333333333"
        newMeetings = "team"
      }
    })
    error_message = "team_json does not depend on ai."
  }
}

run "team_json_names_a_given_storage_account" {
  command = plan

  variables {
    storage_account_name = "acmemeetings"
  }

  assert {
    condition     = jsondecode(output.team_json).team.account == "acmemeetings"
    error_message = "The account in team_json is the storage account that is made."
  }
}

run "app_client_id_in_upper_case_is_printed_as_given" {
  command = plan

  variables {
    app_client_id = "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA"
  }

  assert {
    condition     = jsondecode(output.team_json).team.clientId == "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA"
    error_message = "A GUID in upper case is taken, and the team file prints it as given."
  }
}

run "next_steps_send_the_team_link" {
  command = plan

  assert {
    condition     = strcontains(output.next_steps, "  1. Send this link to the people who use Arvid. They paste it in Settings, Team meetings, or click it in a mail:\n       terraform output -raw team_link\n") && strcontains(output.next_steps, "terraform output -raw ai_json > ai.json")
    error_message = "With ai on, the next steps send the team link first, then save ai.json."
  }

  assert {
    condition     = !strcontains(output.next_steps, "team_json") && !strcontains(output.next_steps, "team.json")
    error_message = "The next steps never ask for the team file."
  }

  assert {
    condition     = strcontains(output.next_steps, "\nAI resource: https://acme-arvid-ai.services.ai.azure.com\nMeeting storage: https://acmearvidmeetings.blob.core.windows.net/meetings/\n")
    error_message = "With ai on, the AI resource and the meeting storage lines start at the left edge, one under the other."
  }
}

run "next_steps_with_ai_off_send_only_the_team_link" {
  command = plan

  variables {
    ai = false
  }

  assert {
    condition = (
      strcontains(output.next_steps, "terraform output -raw team_link") &&
      !strcontains(output.next_steps, "team_json") &&
      !strcontains(output.next_steps, "team.json") &&
      !strcontains(output.next_steps, "ai_json") &&
      !strcontains(output.next_steps, "ai.json") &&
      !strcontains(output.next_steps, "oauth-clients.json")
    )
    error_message = "With ai off, the next steps send the team link and never ask for a team file, ai.json or oauth-clients.json."
  }

  assert {
    condition     = strcontains(output.next_steps, "\n  2. Add people to the Arvid users group")
    error_message = "With ai off, adding people is step 2."
  }
}
