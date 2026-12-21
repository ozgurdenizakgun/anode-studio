#!/usr/bin/perl
# Tiny static server for the offline copy (macOS comes with Perl): only this computer can reach it,
# and it only serves the files that are in app/ when it starts. usage: serve.pl <app folder>
use strict; use warnings;
use File::Find; use IO::Socket::INET;
my $root = $ARGV[0] or die "usage: serve.pl <app folder>\n";
my %mime = (html => 'text/html; charset=utf-8', js => 'text/javascript', css => 'text/css', wasm => 'application/wasm',
            png => 'image/png', webmanifest => 'application/manifest+json');
my %files;
find({ no_chdir => 1, wanted => sub { if (-f $_) { my $u = substr($_, length $root); $files{$u} = $_; } } }, $root);
$files{'/'} = $files{'/index.html'} or die "index.html is missing\n";
my ($port, $server) = (8780);
for (1 .. 20) {
  $server = IO::Socket::INET->new(LocalAddr => '127.0.0.1', LocalPort => $port, Listen => 32, ReuseAddr => 1) and last;
  $port++;
}
die "No free port\n" unless $server;
$SIG{CHLD} = 'IGNORE';
$| = 1;
my $url = "http://127.0.0.1:$port/";
print "Anode Studio: $url\nKapatmak icin bu pencereyi kapat / close this window to quit.\n";
system('open', $url) unless $ENV{ANODE_NO_BROWSER};
while (1) {
  my $c = $server->accept or next;
  my $pid = fork; # one process per connection: browsers open spare ones that stay silent
  if (!defined $pid || $pid) { close $c; next; }
  close $server; alarm 60;
  my $line = <$c> // ''; while (defined(my $h = <$c>)) { last if $h =~ /^\r?\n$/; }
  my ($method, $path) = $line =~ m{^(GET|HEAD) (/[^ ?]*)} ? ($1, $2) : ('GET', '');
  my ($status, $type, $body) = ('404 Not Found', 'text/plain', 'Not found');
  if (my $f = $files{$path}) {
    open my $in, '<:raw', $f or exit;
    local $/; $body = <$in>; $status = '200 OK';
    $type = $mime{ ($f =~ /\.(\w+)$/)[0] // '' } // 'application/octet-stream';
  }
  binmode $c;
  print $c "HTTP/1.1 $status\r\nContent-Type: $type\r\nContent-Length: " . length($body) . "\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n" . ($method eq 'HEAD' ? '' : $body);
  close $c; exit;
}
