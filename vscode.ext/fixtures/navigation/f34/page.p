@CLASS
PageHost

@config[]
  $self._availableTabs[
    $.module[models/profile/accounts.p@aqlProfileCompanyAccounts]
    $.profiles[models/profile/cao_profile.p@aqlCAOProfile]
    $.metaProfiles[models/profile/msk_metaprofile.p@aqlMSKMetaprofile]
    $.withCtor[models/profile/accounts.p@aqlProfileCompanyAccounts::create]
  ]

@calls[]
  ^router.middleware[pf2/lib/web/middleware.p@pfCommonMiddleware;pf2/lib/web/middleware.p@pfCommonMiddleware::create]
  ^router.module[/api/v1;controllers/profile/api.p@aqlProfileAPI]
  ^assignServiceModule[models/profile/service.p@ServiceModule]
  ^assignUtilsModule[models/profile/utils.p@UtilsModule]
  ^app.assignCommand[controllers/command.p@AppCommand]
  ^resolveClassPath[profile/cp_accounts.p@aqlCPAccounts]
  ^resolveRoot[/models/profile/cao_profile.p@aqlCAOProfile]
  ^roundCall(models/profile/accounts.p@aqlProfileCompanyAccounts)
  ^nestedRound((models/profile/accounts.p@aqlProfileCompanyAccounts))

@excluded[]
# models/profile/accounts.p@aqlProfileCompanyAccounts
## models/profile/accounts.p@aqlProfileCompanyAccounts docs
  ^rem{ models/profile/accounts.p@aqlProfileCompanyAccounts }
  <div data-path="models/profile/accounts.p@aqlProfileCompanyAccounts">models/profile/accounts.p@aqlProfileCompanyAccounts</div>
  $self.dynPrefix[prefix$models/profile/accounts.p@aqlProfileCompanyAccounts]
  $self.dynSuffix[models/profile/accounts.p@aqlProfileCompanyAccounts$suffix]
  $self.dynCall[models/profile/accounts.p@aqlProfileCompanyAccounts^string:upper[]]
  ^process{ $.module[models/profile/accounts.p@aqlProfileCompanyAccounts] }
  ^eval{ $.module[models/profile/accounts.p@aqlProfileCompanyAccounts] }
  ^if($ok){ models/profile/accounts.p@aqlProfileCompanyAccounts }
  ^if($ok){ ^noop[] models/profile/accounts.p@aqlProfileCompanyAccounts }
  ^block[]{
    models/profile/accounts.p@aqlProfileCompanyAccounts
  }
  $self.dynSpacePrefix[$var models/profile/accounts.p@aqlProfileCompanyAccounts]
  $self.dynSpaceSuffix[models/profile/accounts.p@aqlProfileCompanyAccounts $suffix]
  $self.notWhole[see models/profile/accounts.p@aqlProfileCompanyAccounts]

@unresolved[]
  $self.ambiguous[sub/dup.p@DupAlpha]
  $self.missingFile[nofile/missing.p@aqlProfileCompanyAccounts]
  $self.missingClass[models/profile/accounts.p@AbsentClass]
  $self.pathOnly[models/profile/accounts.p]
  $self.classOnly[ServiceModule]
