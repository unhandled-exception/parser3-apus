@conf[filespec]
^if(def $env:PATH_TRANSLATED){
  ^if(^env:PATH_TRANSLATED.pos[strings.html]>=0){
    $confdir[^file:dirname[$filespec]]
    $CHARSETS[
      $.windows-1251[$confdir/../../parser3/etc/parser3.charsets/windows-1251.cfg]
    ]
  }
}
