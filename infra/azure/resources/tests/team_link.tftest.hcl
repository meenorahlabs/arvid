# The team link: the six values of team_json as named parts of an arvid://connect-team link, which a person pastes
# in Arvid (Settings, Team meetings, Paste link) or clicks. Arvid reads the kind of storage first (vendor=azure),
# then that kind's parts, and shows the same confirm screen as for the team file. Plan-only tests with a mocked
# azurerm provider: no credentials, nothing real. These tests are run with Terraform 1.17.3; Terraform 1.5 cannot
# run them.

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

run "team_link_names_the_six_values_in_the_order_arvid_builds_them" {
  command = plan

  assert {
    condition     = output.team_link == "arvid://connect-team?vendor=azure&account=acmearvidmeetings&container=meetings&tenantId=22222222-2222-2222-2222-222222222222&clientId=33333333-3333-3333-3333-333333333333&newMeetings=team"
    error_message = "team_link is arvid://connect-team? with vendor, account, container, tenantId, clientId and newMeetings, in that order and nothing else; new_meetings not set is team."
  }

  assert {
    condition     = startswith(output.team_link, "arvid://connect-team?vendor=azure&")
    error_message = "The kind of storage comes first: Arvid reads vendor before any other part."
  }
}

run "team_link_with_new_meetings_private" {
  command = plan

  variables {
    new_meetings = "private"
  }

  assert {
    condition     = output.team_link == "arvid://connect-team?vendor=azure&account=acmearvidmeetings&container=meetings&tenantId=22222222-2222-2222-2222-222222222222&clientId=33333333-3333-3333-3333-333333333333&newMeetings=private"
    error_message = "new_meetings = \"private\" ends the link with newMeetings=private, and nothing else changes."
  }
}

run "team_link_is_printed_with_ai_off" {
  command = plan

  variables {
    ai = false
  }

  assert {
    condition     = output.team_link == "arvid://connect-team?vendor=azure&account=acmearvidmeetings&container=meetings&tenantId=22222222-2222-2222-2222-222222222222&clientId=33333333-3333-3333-3333-333333333333&newMeetings=team"
    error_message = "team_link does not depend on ai."
  }
}

run "team_link_and_team_json_name_the_same_storage_within_arvid_s_length" {
  command = plan

  variables {
    storage_account_name = "acmemeetings"
  }

  assert {
    condition     = strcontains(output.team_link, "&account=acmemeetings&") && jsondecode(output.team_json).team.account == "acmemeetings" && length(output.team_link) <= 260
    error_message = "The link and the team file name the storage account that is made, and the link stays within the 260 characters Arvid reads."
  }
}
