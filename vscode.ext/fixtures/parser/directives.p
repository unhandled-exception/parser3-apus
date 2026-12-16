@USE
/lib/base.p
relative/child.p

@CLASS
First

@OPTIONS
static
locals

@foo[a;*rest;.named][locals;result] comment without hash
body text

@CLASS
Second

@BASE
First

@bar[]	comment with tab
body
