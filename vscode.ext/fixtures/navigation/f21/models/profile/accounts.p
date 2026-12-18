@USE
structs.p
@CLASS
aqlProfileCoreAccounts
@BASE
pfModelTable
@OPTIONS
locals

@create[aOptions]
  ^self.addFields[
    $.accountID[$.dbField[account_id] $.primary(true) $.label[]]
    $.isOutdated[$.dbField[is_outdated] $.processor[bool] $.label[]]
    $.forceClosedAt[$.dbField[force_closed_at] $.processor[date]]
  ]
  ^self.addField[customField;$.dbField[custom_field]]

@read[]
  $self.TE
  $self.accountID
  $self.isOutdated
  $self.forceClosedAt
  $self.customField
  $localTE[$self.TE]

@close[aAccount]
  ^self.asContext[update]{
    update $self.TE
       set $self.isOutdated = 1,
           $self.forceClosedAt = coalesce($self.forceClosedAt, current_date)
       where $self.accountID = '^aAccount.accountID'
  }

@write[]
  $self.TE[1]

@CLASS
aqlProfileCoreAccountsChild
@BASE
aqlProfileCoreAccounts

@childRead[]
  $result[$self.TE]

@CLASS
aqlProfileCorePlainAccounts
@BASE
pfModelTable

@readPlain[]
  $result[$TE]

@writePlain[]
  $TE[1]
