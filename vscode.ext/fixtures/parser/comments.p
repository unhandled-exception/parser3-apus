@main[]
# column 1 comment with $notVariable and ^notCall[]
  # indented hash is literal text
	# tab-prefixed hash is literal text
^if(
    $age >= 18 # comment (nested) continues to end of line
    && $age <= 65
){
    allowed
}
^rem{
  ^if($x){valid code}
  nested { braces } and escaped ^} brace
  ^bad[unclosed
}
^rem{ invalid $x[ and ^unclosed }
^rem{ ^rem{ deeply nested } }
