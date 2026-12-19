@CLASS
NotificationsController

@BASE
BaseController

## Показывает документацию уведомлений
@/docs/notifications[]
  $result[1]

@/download/mass-notification-pdf<get>[aRequest]
  $result[2]

@/parts/balance/month-services<get>[aRequest]
  $result[3]

@/parts/balance/month-services<post>[aRequest]
  $result[4]

@/parts/balance/year-services[]
  $result[5]

@/INDEX[]
  $result[index]

@/INDEX<get>[aRequest]
  $result[index get]

@/<get>[aRequest]
  $result[root get]

@/[]
  $result[root]

@/self-route[]
  $result[self route]

@/other[]
  $result[other]

@/base-override[]
  $result[own override]

@/split-path<get>[aRequest]
  $result[split get]

@/commented[] Комментарий заголовка
  $result[commented]

@/DEFAULT[]
  $result[default]

@route[]
  ^router.assign[docs/notifications/:template;docs/notifications]
  ^router.assign[download/mass-notification-pdf/:type/:year;/download/mass-notification-pdf]
  ^router.assign[parts/balance/month-services/:period;parts/balance/month-services]
  ^router.assign[parts/balance/year-services/:year;Parts/Balance/Year-Services]
  ^router.assign[root; /]
  ^router.assign[base-only;base-only]
  ^router.assign[base-override;base-override]
  ^router.assign[split;split-path]
  ^router.assign[missing/:id;missing/target]
  ^router.assign[unsupported/:id;call::someHandler]
  ^router.assign[unsupported-arrow/:id;call->someHandler]
  ^router.assign[render-route;render::views/base.pt]
  ^router.assign[redirect-route;redirect::/elsewhere]
  ^router.assign[render-arrow-route;render->views/base.pt]
  ^router.assign[redirect-arrow-route;redirect->/elsewhere]
  ^router.assign[hash-route;$.call[handler]]
  ^router.assign[hash-render-route;$.render[views/base.pt]]
  ^router.assign[hash-redirect-route;$.redirect[/elsewhere]]
  ^router.assign[dynamic-route;docs/$name]
  ^router.assign[expr-paren-route;$(docs/notifications)]
  ^router.assign[expr-bracket-route;$[docs/notifications]]
  ^router.assign[trap-route;parts/*rest]
  ^router.assign[vars-route;parts/:period]
  ^router.assign[commented;commented]
  ^router.assign[quoted-route;"docs/notifications"]
  ^router.assign[expr-space-route;docs/notifications + extra]
  ^router.assign[quote's-route/:id;docs/notifications]
  ^self.router.assign[self-route;self-route]
  ^other.assign[other-class-target;other-class-target]
