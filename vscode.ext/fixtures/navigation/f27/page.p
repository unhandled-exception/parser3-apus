@CLASS
Page

@show[]
  ^render[views/child.pt;$.title[First] $.context[$.subtitle[Sub]]]
  ^render[views/child.pt@main;$.title[Second]]
  ^router.assign[/route;$.render[$.template[views/base.pt] $.context[$.title[Router]]]]
  ^self.render[views/child.pt;$.title[SelfRender]]
  ^template.render[views/own.pt;$.title[OwnRender]]
  ^include[views/runtime.pt;$.title[RuntimeRender]]
  $tpl[$.template[views/child.pt@main]]
  ^render[copy.pt;$.title[No]]
  ^render[imp2.pt]
  ^render[views/local_write.pt;$.foo[Render]]
