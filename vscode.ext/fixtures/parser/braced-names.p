@main[]
  ^if(!def ${self.some-option}){
    ${self.some-option}
  }

  ^if(${other.some-option} eq "$aOption-bar"){
    ${self.nested.$sub-name}
  }

  $result[${demo/section:field-name}]
