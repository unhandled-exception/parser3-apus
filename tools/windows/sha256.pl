use strict;
use warnings;
use Digest::SHA qw(sha256_hex);

open my $fh, '<', $ARGV[0] or die "cannot open $ARGV[0]: $!\n";
binmode $fh;
local $/;
print sha256_hex(<$fh>), "\n";
