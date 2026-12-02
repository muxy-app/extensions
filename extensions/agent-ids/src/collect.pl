use strict;
use warnings;
use Errno qw(ENOENT ELOOP);
use Fcntl qw(O_RDONLY O_NOFOLLOW O_NONBLOCK :mode);
use JSON::PP ();
use Time::HiRes ();

# Record format version 5. Each line is one record. Fields are separated by a tab.
# Only derived values leave this program: no command line, no environment value
# except the Muxy session and computer IDs, no file content and no file name.

$ENV{PATH} = "/usr/bin:/bin:/usr/sbin:/sbin";
$ENV{LC_ALL} = "C";

my $UUID = qr/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
my $HEX32 = qr/\A[0-9a-f]{32}\z/;
my $STATE_MAX = 2 * 1024 * 1024;
my $CATALOG_MAX = 16 * 1024 * 1024;
my $SESSION_MAX = 64 * 1024;

# Tests set these hooks after they load this file with `do`. The scan itself never sets them.
our %TEST_HOOK;

# Commands of codex-cli 0.167.0 that open no conversation in the terminal (`codex --help`, 2026-11-30).
my %CODEX_BATCH = map { $_ => 1 } qw(
  a app app-server apply archive cloud completion debug delete doctor e exec exec-server features help login logout
  mcp mcp-server migrate-nfs-db migrate-rollouts plugin proto queue remote-control review sandbox unarchive update
);
# Options of codex-cli 0.167.0 (`codex --help`, `codex resume --help`, 2026-11-25).
# `-i` and `--image` take more than one value, so they are not in these lists: a
# word after them can be an image or the next argument. Any option that is not in
# these lists makes the rest of the command line unknown.
my %CODEX_VALUE = map { $_ => 1 } qw(-c --config -m --model -p --profile -s --sandbox -a --ask-for-approval -C --cd --enable --disable --add-dir --local-provider --remote --remote-auth-token-env);
my %CODEX_FLAG = map { $_ => 1 } qw(--strict-config --oss --approve-for-me --dangerously-bypass-approvals-and-sandbox --dangerously-bypass-hook-trust --worktree --search --no-alt-screen --no-daemon --all --include-non-interactive);
my %CODEX_EXIT = map { $_ => 1 } qw(-h --help -V --version);

sub basename_of {
  my ($path) = @_;
  $path =~ s{.*/}{}s;
  return $path;
}

sub canonical_u64 {
  my ($text) = @_;
  return 0 unless defined $text && $text =~ /\A[1-9][0-9]{0,19}\z/;
  return length($text) < 20 || $text le "18446744073709551615";
}

sub run_capture {
  my @command = @_;
  open(my $pipe, "-|", @command) or return undef;
  local $/;
  my $output = <$pipe>;
  close($pipe);
  return $? == 0 ? ($output // "") : undef;
}

# Reads one regular file in a folder. The folder must not be a symlink. The file
# must not be a symlink, must be a regular file before and after it is opened,
# and must not be larger than $max. A FIFO or a device is never opened.
sub safe_read {
  my ($folder, $name, $max) = @_;
  $folder =~ s{(?<=.)/+\z}{};
  return ("no-folder") unless $folder =~ m{\A/} && $folder !~ m{(?:\A|/)\.\.?(?:/|\z)};
  my @folder_info = lstat($folder);
  return ("no-folder") unless @folder_info;
  return ("symlink") if S_ISLNK($folder_info[2]);
  return ("no-folder") unless S_ISDIR($folder_info[2]);
  chdir($folder) or return ("unreadable");
  my @here = stat(".");
  return ("folder-changed") unless @here && $here[0] == $folder_info[0] && $here[1] == $folder_info[1];
  my @before = lstat($name);
  return ("missing") if !@before && $! == ENOENT;
  return ("unreadable") unless @before;
  return ("symlink") if S_ISLNK($before[2]);
  return ("not-a-file") unless S_ISREG($before[2]);
  return ("too-large") if $before[7] > $max;
  $TEST_HOOK{after_lstat}->($name) if $TEST_HOOK{after_lstat};
  my $handle;
  unless (sysopen($handle, $name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)) {
    return ("missing") if $! == ENOENT;
    return ("symlink") if $! == ELOOP;
    return ("unreadable");
  }
  my @opened = stat($handle);
  unless (@opened && S_ISREG($opened[2]) && $opened[0] == $before[0] && $opened[1] == $before[1]) {
    close($handle);
    return ("not-a-file");
  }
  if ($opened[7] > $max) {
    close($handle);
    return ("too-large");
  }
  my $modified = (Time::HiRes::stat($handle))[9];
  $TEST_HOOK{after_open}->($name) if $TEST_HOOK{after_open};
  my $data = "";
  my $consumed = 0;
  while (length($data) <= $max) {
    my $got = sysread($handle, my $chunk, $max + 1 - length($data));
    unless (defined $got) {
      close($handle);
      return ("unreadable");
    }
    last if $got == 0;
    $consumed += $got;
    $data .= $chunk;
  }
  $TEST_HOOK{after_read}->(length($data), $consumed) if $TEST_HOOK{after_read};
  close($handle);
  return ("too-large") if length($data) > $max;
  return ("ok", $data, $modified);
}

sub decode_json_object {
  my ($text, $bignum) = @_;
  my $parser = JSON::PP->new;
  $parser->allow_bignum if $bignum;
  my $value = eval { $parser->decode($text) };
  return ref($value) eq "HASH" ? $value : undef;
}

sub plain_string {
  my ($value) = @_;
  return defined($value) && !ref($value) ? $value : undef;
}

sub pane_records {
  my ($number, $state) = @_;
  my $servers = ref($state->{servers}) eq "HASH" ? $state->{servers} : {};
  my $output = "";
  for my $project (ref($state->{projects}) eq "ARRAY" ? @{ $state->{projects} } : ()) {
    next unless ref($project) eq "HASH";
    my $server_key = plain_string($project->{server_id});
    my $entry = defined $server_key ? $servers->{$server_key} : undef;
    my $identity = ref($entry) eq "HASH" ? plain_string($entry->{identity}) : undef;
    my $server = defined $identity && $identity =~ $HEX32 ? $identity : "-";
    for my $tab (ref($project->{tabs}) eq "ARRAY" ? @{ $project->{tabs} } : ()) {
      next unless ref($tab) eq "HASH";
      my $tab_id = plain_string($tab->{id});
      next unless defined $tab_id && $tab_id =~ $HEX32;
      for my $pane (ref($tab->{panes}) eq "ARRAY" ? @{ $tab->{panes} } : ()) {
        next unless ref($pane) eq "HASH";
        my $pane_id = plain_string($pane->{id});
        my $content = $pane->{content};
        next unless defined $pane_id && $pane_id =~ $HEX32 && ref($content) eq "HASH";
        my $type = plain_string($content->{type});
        next unless defined $type && $type eq "terminal";
        my $session = "-";
        if (defined $content->{session}) {
          $session = "$content->{session}";
          next unless canonical_u64($session);
        }
        $output .= "M\t$number\t$pane_id\t$tab_id\t$server\t$session\n";
      }
    }
  }
  return $output;
}

# Returns the number of Muxy data folders that have a terminal pane.
sub read_profiles {
  my $home = $ENV{HOME} // "";
  my @folders = ($ENV{MUXY_DIR} // "");
  push @folders, $home =~ m{\A/} ? ("$home/Library/Application Support/Muxy 2", "$home/Library/Application Support/Muxy Dev") : ("", "");
  my $number = 0;
  my $good = 0;
  for my $folder (@folders) {
    $number += 1;
    next unless $folder =~ m{\A/};
    next unless lstat("$folder/desktop-state.json");
    my ($status, $data) = safe_read($folder, "desktop-state.json", $STATE_MAX);
    if ($status ne "ok") {
      my $shown = $status eq "too-large" || $status eq "unreadable" ? $status : "not-a-file";
      print "D\t$number\t$shown\n";
      next;
    }
    my $state = decode_json_object($data, 1);
    unless ($state) {
      print "D\t$number\tbad-json\n";
      next;
    }
    my $local = "-";
    my ($catalog_status, $catalog_data) = safe_read("$folder/sessions", "catalog.json", $CATALOG_MAX);
    if ($catalog_status eq "ok") {
      my $catalog = decode_json_object($catalog_data, 1);
      my $server = $catalog ? plain_string($catalog->{server}) : undef;
      $local = $server if defined $server && $server =~ $HEX32;
    }
    my $panes = pane_records($number, $state);
    print "D\t$number\tok\nI\t$number\t$local\n", $panes;
    $good += 1 if $panes ne "";
  }
  return $good;
}

# Parses the KERN_PROCARGS2 buffer: argc, the executable path, padding, argc
# argument strings, then environment strings up to an empty string.
sub parse_procargs {
  my ($raw) = @_;
  return undef if length($raw) < 5;
  my $argc = unpack("l", substr($raw, 0, 4));
  return undef if $argc < 1 || $argc > 65536;
  my $end = index($raw, "\0", 4);
  return undef if $end < 0;
  my $exe = substr($raw, 4, $end - 4);
  my $position = $end;
  $position += 1 while $position < length($raw) && substr($raw, $position, 1) eq "\0";
  my @argv;
  for (1 .. $argc) {
    my $next = index($raw, "\0", $position);
    return undef if $next < 0;
    push @argv, substr($raw, $position, $next - $position);
    $position = $next + 1;
  }
  my @environment;
  while ($position < length($raw)) {
    my $next = index($raw, "\0", $position);
    last if $next < 0;
    my $item = substr($raw, $position, $next - $position);
    last if $item eq "";
    push @environment, $item;
    $position = $next + 1;
  }
  return { exe => $exe, argv => \@argv, env => \@environment };
}

sub procargs {
  my ($pid) = @_;
  my $mib = pack("l3", 1, 49, $pid);    # CTL_KERN, KERN_PROCARGS2, pid
  my $capacity = 1024 * 1024;           # ARG_MAX on macOS
  my $buffer = "\0" x $capacity;
  my $length = pack("Q", $capacity);
  return undef unless syscall(202, $mib, 3, $buffer, $length, 0, 0) == 0;    # SYS___sysctl
  return parse_procargs(substr($buffer, 0, unpack("Q", $length)));
}

# The exact start time of a process, in seconds with microseconds: kinfo_proc.kp_proc.p_starttime.
sub start_time {
  my ($pid) = @_;
  my $mib = pack("l4", 1, 14, 1, $pid);    # CTL_KERN, KERN_PROC, KERN_PROC_PID, pid
  my $buffer = "\0" x 4096;
  my $length = pack("Q", 4096);
  return undef unless syscall(202, $mib, 4, $buffer, $length, 0, 0) == 0;    # SYS___sysctl
  return undef unless unpack("Q", $length) == 648;
  my ($seconds, $microseconds) = unpack("q l", substr($buffer, 0, 12));
  return $seconds + $microseconds / 1_000_000;
}

sub env_all {
  my ($environment, $name) = @_;
  my $prefix = "$name=";
  return map { substr($_, length($prefix)) } grep { index($_, $prefix) == 0 } @$environment;
}

sub env_one {
  my @values = env_all(@_);
  return @values == 1 ? $values[0] : undef;
}

# A node process is Claude Code only if its session file says so.
sub agent_kind {
  my ($args) = @_;
  my %names = map { basename_of($_) => 1 } $args->{argv}[0], $args->{exe};
  for my $kind (qw(claude codex node)) {
    return $kind if $names{$kind};
  }
  return undef;
}

# The kind of a Codex option: value (the next word is its value), flag, exit
# (help or version), or unknown.
sub codex_option {
  my ($token) = @_;
  return "exit" if $CODEX_EXIT{$token};
  return "value" if $CODEX_VALUE{$token};
  return "flag" if $CODEX_FLAG{$token};
  return "flag" if $token =~ /\A(--[a-z0-9-]+)=/ && $CODEX_VALUE{$1};
  return "flag" if $token =~ /\A(-[A-Za-z])./s && $CODEX_VALUE{$1};    # the value is in the same word
  return "unknown";
}

# Returns (role, launch-time ID). Role: screen, fork or batch. The ID is used only
# if the scan knows every option after `resume`. --last is not in the lists: with
# it, Codex resumes another conversation, and the word after `resume` is the prompt.
sub codex_role {
  my ($args) = @_;
  for (my $i = 0; $i < @$args; $i++) {
    my $token = $args->[$i];
    last if $token eq "--";
    if ($token =~ /\A-/) {
      my $kind = codex_option($token);
      return ("batch", "-") if $kind eq "exit";
      return ("screen", "-") if $kind eq "unknown";
      $i += 1 if $kind eq "value";
      next;
    }
    return ("batch", "-") if $CODEX_BATCH{$token};
    if ($token eq "resume" || $token eq "fork") {
      my $role = $token eq "fork" ? "fork" : "screen";
      my ($target, $unknown);
      for (my $j = $i + 1; $j < @$args; $j++) {
        my $value = $args->[$j];
        if ($value eq "--") {
          $target //= $args->[ $j + 1 ];
          last;
        }
        if ($value =~ /\A-/) {
          my $kind = codex_option($value);
          return ("batch", "-") if $kind eq "exit";
          $unknown = 1 if $kind eq "unknown";
          $j += 1 if $kind eq "value";
          next;
        }
        $target //= $value;
      }
      return ($role, $role eq "screen" && !$unknown && defined $target && $target =~ /\A$UUID\z/ ? lc($target) : "-");
    }
    return ("screen", "-");
  }
  return ("screen", "-");
}

sub process_list {
  my $output = run_capture("/bin/ps", "-A", "-ww", "-o", "pid=,ppid=,pgid=,tpgid=,uid=,tty=,lstart=,comm=");
  return undef unless defined $output;
  my %list;
  for my $line (split /\n/, $output) {
    my ($pid, $ppid, $group, $front, $uid, $tty, $start, $comm) = $line =~ /\A\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)\z/ or next;
    $start =~ s/\s+/ /g;
    if (exists $list{$pid}) {
      $list{$pid}{duplicate} = 1;
      next;
    }
    $list{$pid} = { ppid => $ppid, front => $group == $front ? 1 : 0, uid => $uid, tty => $tty, start => $start, comm => $comm };
  }
  return \%list;
}

sub session_record {
  my ($pid, $environment) = @_;
  my @config = env_all($environment, "CLAUDE_CONFIG_DIR");
  my $folder;
  if (@config == 1) {
    $folder = $config[0];
  } elsif (@config == 0) {
    my @home = env_all($environment, "HOME");
    $folder = "$home[0]/.claude" if @home == 1 && $home[0] ne "";
  }
  return "S\t$pid\tunknown-config\n" unless defined $folder && $folder =~ m{\A/};
  my ($status, $data, $modified) = safe_read("$folder/sessions", "$pid.json", $SESSION_MAX);
  $status = "no-config-folder" if $status eq "no-folder";
  return "S\t$pid\t$status\n" unless $status eq "ok";
  my $started = start_time($pid);
  return "S\t$pid\tunreadable\n" unless defined $started;
  return "S\t$pid\tstale\n" if $modified < $started;
  my $json = decode_json_object($data, 0);
  return "S\t$pid\tbad-json\n" unless $json;
  my $owner = plain_string($json->{pid});
  return "S\t$pid\tother-process\n" unless defined $owner && $owner =~ /\A[0-9]+\z/ && $owner == $pid;
  # Claude Code writes the start time of its process, as ps shows it in UTC.
  my $recorded = plain_string($json->{procStart});
  return "S\t$pid\tno-start\n" unless defined $recorded;
  my $actual = gmtime(int($started));
  s/\s+/ /g for $recorded, $actual;
  return "S\t$pid\tstale\n" unless $recorded eq $actual;
  my $kind = plain_string($json->{kind});
  return "S\t$pid\tnot-interactive\n" unless defined $kind && $kind eq "interactive";
  my $id = plain_string($json->{sessionId});
  return "S\t$pid\tbad-id\n" unless defined $id && $id =~ /\A$UUID\z/;
  return "S\t$pid\tok\t$id\n";
}

# The process ID of muxy-server if the process is in a terminal that a Muxy server of this
# user started: the first program below muxy-server has the same tty. A program in a second
# terminal (for example tmux) has another tty, and its Muxy values can be those
# of another pane.
sub in_terminal {
  my ($pid, $list) = @_;
  my $mine = sub {
    my ($process) = @_;
    return $process && !$process->{duplicate} && $process->{uid} == $<;
  };
  my %visited;
  for (my $current = $pid; !$visited{$current}++; $current = $list->{$current}{ppid}) {
    my $process = $list->{$current};
    return 0 unless $mine->($process);
    my $parent = $list->{ $process->{ppid} };
    return 0 unless $mine->($parent);
    next unless basename_of($parent->{comm}) eq "muxy-server";
    my $tty = $list->{$pid}{tty};
    return $tty =~ /\Atty/ && $tty eq $process->{tty} ? $process->{ppid} : 0;
  }
  return 0;
}

# The muxy program in the app of a Muxy server, and the profile folder of that server.
sub muxy_program {
  my ($server) = @_;
  my ($folder) = $server->{exe} =~ m{\A(/.+\.app/Contents/MacOS)/muxy-server\z} or return;
  my @argv = @{ $server->{argv} };
  my @sockets = map { $argv[ $_ + 1 ] // "" } grep { $argv[$_] eq "--socket" } 0 .. $#argv;
  return unless @sockets == 1;
  my ($profile) = $sockets[0] =~ m{\A(/.+)/server\.sock\z} or return;
  return if grep { m{/\.\.?(?:/|\z)} } $folder, $profile;
  return ("$folder/muxy", $profile);
}

# What the Muxy server of this profile says: session -> claude, codex or other. The server
# looks at the foreground programs of each terminal that it owns. `server status` never
# starts a server. `activity list` can start one, so it runs only after that answer.
sub muxy_agents {
  my ($program, $profile) = @_;
  return undef unless -f $program && -x _;
  local $ENV{MUXY_DIR} = $profile;
  alarm(10);    # no answer ends the scan
  my $output = defined run_capture($program, "server", "status", "--json") ? run_capture($program, "activity", "list", "--json") : undef;
  alarm(0);
  my $answer = defined $output ? decode_json_object($output, 1) : undef;
  return undef unless $answer && ref($answer->{agents}) eq "ARRAY";
  my %seen;
  for my $item (@{ $answer->{agents} }) {
    return undef unless ref($item) eq "HASH";
    my ($session, $provider) = map { plain_string($item->{$_}) } qw(session provider);
    return undef unless canonical_u64($session) && defined $provider;
    my $kind = $provider eq "Claude" ? "claude" : $provider eq "Codex" ? "codex" : "other";
    $seen{$session} = !defined $seen{$session} || $seen{$session} eq $kind ? $kind : "other";
  }
  return \%seen;
}

sub changed {
  my ($was, $now, $pid) = @_;
  return 1 unless $now && !$now->{duplicate};
  for my $field (qw(ppid front start uid tty)) {
    return 1 unless $now->{$field} eq $was->{$field};
  }
  my $args = procargs($pid) or return 1;
  return 1 unless $args->{exe} eq $was->{args}{exe};
  return 1 unless join("\0", @{ $args->{argv} }) eq join("\0", @{ $was->{args}{argv} });
  return 1 unless join("\0", @{ $args->{env} }) eq join("\0", @{ $was->{args}{env} });
  return 0;
}

# The processes in a Muxy terminal, with their arguments, Muxy server and Muxy session.
# The session is undef if the process has no valid one.
sub terminal_processes {
  my ($list) = @_;
  my %found;
  for my $pid (keys %$list) {
    my $muxy = in_terminal($pid, $list) or next;
    my $args = procargs($pid) or next;
    my $session = env_one($args->{env}, "MUXY_SESSION_ID");
    $found{$pid} = { %{ $list->{$pid} }, args => $args, muxy => $muxy, session => canonical_u64($session) ? $session : undef };
  }
  return \%found;
}

sub collect {
  my (%hook) = @_;
  print "V\t5\n";
  # Muxy runs this program on the server of the page's project. With no Muxy panes
  # there, no pane can match, so the program stops before it reads the processes.
  unless (read_profiles()) {
    print "Z\tend\n";
    return;
  }
  my $before = process_list();
  unless ($before) {
    print "X\tps\nZ\tend\n";
    return;
  }
  my $members = terminal_processes($before);
  my (%agents, %batch);
  for my $pid (keys %$members) {
    my $agent = $members->{$pid};
    next unless $agent->{front} && defined $agent->{session};
    $agent->{kind} = agent_kind($agent->{args}) // next;
    if ($agent->{kind} eq "codex") {
      my (undef, @words) = @{ $agent->{args}{argv} };
      @$agent{qw(role launch)} = codex_role(\@words);
    } else {
      @$agent{qw(role launch)} = ("screen", "-");
      $agent->{record} = session_record($pid, $agent->{args}{env});
      next if $agent->{kind} eq "node" && $agent->{record} !~ /\AS\t\d+\tok\t/;
      $agent->{kind} = "claude";
    }
    if ($agent->{role} eq "batch") {
      $batch{$pid} = $agent->{ppid};
      next;
    }
    my $server = env_one($agent->{args}{env}, "MUXY_SERVER_ID");
    $agent->{server} = defined $server && $server =~ $HEX32 ? $server : "-";
    $agents{$pid} = $agent;
  }
  my @pids = sort { $a <=> $b } keys %agents;
  for my $pid (@pids) {
    my $agent = $agents{$pid};
    my $parent = $agent->{ppid};
    my %links;
    while (exists $batch{$parent} && !$links{$parent}++) {
      $parent = $batch{$parent};
    }
    $agent->{links} = $agents{$parent} ? [ keys %links ] : [];
    $parent = "-" unless $agents{$parent};
    print join("\t", "A", $agent->{kind}, $pid, $parent, @$agent{qw(session server role launch)}), "\n";
  }
  for my $pid (@pids) {
    my $agent = $agents{$pid};
    print $agent->{record} if defined $agent->{record};
  }
  $hook{after_reads}->() if $hook{after_reads};
  # Each server answers only for the terminals that it started.
  my (%profiles, %answers);
  for my $muxy (map { $_->{muxy} } values %$members) {
    next if exists $profiles{$muxy};
    my ($program, $profile) = muxy_program(procargs($muxy) // { exe => "", argv => [] });
    $profiles{$muxy} = defined $program ? "$program\0$profile" : "";
  }
  for my $key (grep { $_ ne "" } map { $profiles{ $agents{$_}{muxy} } } @pids) {
    $answers{$key} = muxy_agents(split /\0/, $key) unless exists $answers{$key};
  }
  my $after = process_list();
  unless ($after) {
    print "X\tps\nZ\tend\n";
    return;
  }
  # Each Muxy terminal has one session and one tty. If one session is in two
  # terminals, or two sessions are in one, some Muxy values came from another pane.
  my (%ttys, %sessions);
  my @members = (values %$members, values %{ terminal_processes($after) });
  for my $member (grep { defined $_->{session} } @members) {
    $ttys{ $member->{session} }{ $member->{tty} } = 1;
    $sessions{ $member->{tty} }{ $member->{session} } = 1;
  }
  # An agent in a terminal whose session is not known can be the agent that the server
  # sees in any session, so nothing confirms the other agents of that kind.
  my %lost;
  for my $member (grep { $_->{front} && !$sessions{ $_->{tty} } } @members) {
    my $kind = agent_kind($member->{args}) // next;
    $lost{ $profiles{ $member->{muxy} } // "" }{$kind} = 1;
  }
  my %seen;
  for my $agent (@agents{@pids}) {
    my ($key, $session) = ($profiles{ $agent->{muxy} }, $agent->{session});
    my $kind = $answers{$key} ? $answers{$key}{$session} // next : "unknown";
    $kind = "unknown" if $lost{$key}{$kind};
    $seen{$session} = !defined $seen{$session} || $seen{$session} eq $kind ? $kind : "other";
  }
  print map { "G\t$_\t$seen{$_}\n" } sort keys %seen;
  for my $pid (@pids) {
    my $agent = $agents{$pid};
    print "W\t$pid\n" if keys %{ $ttys{ $agent->{session} } } > 1 || keys %{ $sessions{ $agent->{tty} } } > 1;
    my $same = !changed($agent, $after->{$pid}, $pid) && in_terminal($pid, $after)
      && !grep({ changed($members->{$_}, $after->{$_}, $_) } @{ $agent->{links} })
      && (!defined $agent->{record} || session_record($pid, $agent->{args}{env}) eq $agent->{record});
    print "R\t$pid\n" unless $same;
  }
  print "Z\tend\n";
}

collect() unless caller;
1;
