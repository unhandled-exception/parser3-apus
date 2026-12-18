@auto[]
$request:charset[utf-8]
$response:charset[utf-8]
$response:content-type[$.value[text/html] $.charset[$response:charset]]

@CLASS
httpd

@main[result]
^use[$request:uri;$.main(true)]
^MAIN:main[]
