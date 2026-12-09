use strict;
use warnings;
use Cwd ();
use Errno qw(ENOENT ELOOP);
use Fcntl qw(O_RDONLY O_NOFOLLOW O_NONBLOCK :mode);
use JSON::PP ();
use Time::HiRes ();

# Record format version 6. Each line is one record. Fields are separated by a tab.
# Only derived values leave this program: no command line, no environment value
# except the Muxy session and computer IDs, no file content and no file name.
# The program also reads a folder list on its standard input. It prints only the
# index of the folder that matches the config folder of an agent, never a folder.
# For a Codex agent it prints the ID in the name of the lock file that the agent holds
# open, and only if that is a UUID. For each agent it prints yes, no or unknown: is the
# agent in the starting folder of its pane. Never a path.

$ENV{PATH} = "/usr/bin:/bin:/usr/sbin:/sbin";
$ENV{LC_ALL} = "C";

my $UUID = qr/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
my $HEX32 = qr/\A[0-9a-f]{32}\z/;
my $STATE_MAX = 2 * 1024 * 1024;
my $CATALOG_MAX = 16 * 1024 * 1024;
my $SESSION_MAX = 64 * 1024;
my $FOLDERS_MAX = 64;
my $FOLDER_LIST_MAX = 64 * 1024;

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
# What `lsof -F n` writes for a backslash and for the control bytes that have a letter. Any other
# byte that is not printable ASCII is written as \xNN, and a caret stays a caret.
my %LSOF_ESCAPE = ("\\" => "\\", b => "\b", f => "\f", n => "\n", r => "\r", t => "\t");
# Programs that count as a shell in a terminal. A program that is not in this list is
# never taken for a shell, so a terminal with an unknown shell reads as busy.
my %SHELLS = map { $_ => 1 } qw(sh bash zsh fish dash ksh mksh tcsh csh nu elvish xonsh pwsh);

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
  my ($text, $bignum, $utf8) = @_;
  my $parser = JSON::PP->new;
  $parser->allow_bignum if $bignum;
  $parser->utf8 if $utf8;
  my $value = eval { $parser->decode($text) };
  return ref($value) eq "HASH" ? $value : undef;
}

sub plain_string {
  my ($value) = @_;
  return defined($value) && !ref($value) ? $value : undef;
}

# The folder list on standard input: JSON {"folders":["~/.claude", ...]}, at most
# $FOLDERS_MAX folders and $FOLDER_LIST_MAX bytes. Empty or bad input (also text that
# is not UTF-8), a larger list, or an entry that is not a string gives an empty list:
# an entry is never dropped, because the index of a folder is its place in the list.
# Each entry is a byte string of UTF-8, the same bytes for a raw character and for a
# \u escape, so that it names a path in a system call as the environment of a process does.
sub read_folder_list {
  local $/ = \($FOLDER_LIST_MAX + 1);    # reads one byte more than the limit, never the whole input
  my $text = <STDIN>;
  return [] unless defined $text && length($text) <= $FOLDER_LIST_MAX;
  my $list = decode_json_object($text, 0, 1);
  my $folders = $list ? $list->{folders} : undef;
  return [] unless ref($folders) eq "ARRAY" && @$folders <= $FOLDERS_MAX;
  return [] if grep { !defined(plain_string($_)) } @$folders;
  return [ map { my $path = $_; utf8::encode($path); $path } @$folders ];
}

# The real path of an existing folder, or undef. `~` and `~/x` start at $home. A
# relative path is not resolved, because it would start at the folder of the last chdir.
sub resolve_folder {
  my ($text, $home) = @_;
  return undef unless defined $text && $text ne "" && $text !~ /\0/;
  if ($text eq "~" || index($text, "~/") == 0) {
    return undef unless defined $home && $home =~ m{\A/} && $home !~ /\0/;
    $text = $home . substr($text, 1);
  }
  return undef unless $text =~ m{\A/};
  my $real = Cwd::realpath($text);
  return defined $real && $real =~ m{\A/} && -d $real ? $real : undef;
}

# Pane ID -> the starting folder of the pane, from starting_directories in the Muxy data. Each
# value is an array of the bytes of the path. A value that is not such an array is left out, and
# so is a path that is not absolute.
sub starting_folders {
  my ($state) = @_;
  my $saved = $state->{starting_directories};
  return {} unless ref($saved) eq "HASH";
  my %folders;
  for my $pane_id (keys %$saved) {
    my $bytes = $saved->{$pane_id};
    next unless ref($bytes) eq "ARRAY" && @$bytes && !grep { !defined($_) || ref($_) || !/\A(?:[0-9]|[1-9][0-9]|1[0-9][0-9]|2[0-4][0-9]|25[0-5])\z/ } @$bytes;
    my $folder = pack("C*", @$bytes);
    $folders{$pane_id} = $folder if $folder =~ m{\A/};
  }
  return \%folders;
}

# The M records of the terminal panes of a state. $session_of gets pane ID -> session for the
# panes that have one.
sub pane_records {
  my ($number, $state, $session_of) = @_;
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
        $session_of->{$pane_id} = $session unless $session eq "-";
      }
    }
  }
  return $output;
}

# Returns the number of Muxy data folders that have a terminal pane. $folders_by_session gets
# session -> { starting folder => 1 } for the panes of every Muxy data folder that is read.
sub read_profiles {
  my ($folders_by_session) = @_;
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
    my %session_of;
    my $panes = pane_records($number, $state, \%session_of);
    my $starting = starting_folders($state);
    for my $pane_id (keys %session_of) {
      $folders_by_session->{ $session_of{$pane_id} }{ $starting->{$pane_id} } = 1 if defined $starting->{$pane_id};
    }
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

# The config folder of Claude Code in a process: CLAUDE_CONFIG_DIR when it has one
# value, else HOME/.claude. Only an absolute path counts.
sub claude_config_folder {
  my ($environment) = @_;
  my @config = env_all($environment, "CLAUDE_CONFIG_DIR");
  my $folder;
  if (@config == 1) {
    $folder = $config[0];
  } elsif (@config == 0) {
    my @home = env_all($environment, "HOME");
    $folder = "$home[0]/.claude" if @home == 1 && $home[0] ne "";
  }
  return defined $folder && $folder =~ m{\A/} ? $folder : undef;
}

# The home folder of Codex in a process: CODEX_HOME when it has one value and the
# value is an absolute path, else HOME/.codex.
sub codex_home {
  my ($environment) = @_;
  my $folder = env_one($environment, "CODEX_HOME");
  return $folder if defined $folder && $folder =~ m{\A/};
  my @home = env_all($environment, "HOME");
  return @home == 1 && $home[0] =~ m{\A/} ? "$home[0]/.codex" : undef;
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
  my $folder = claude_config_folder($environment);
  return "S\t$pid\tunknown-config\n" unless defined $folder;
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

# The profile in a key "$program\0$profile", or "" for the key "".
sub key_profile {
  my ($key) = @_;
  return (split /\0/, $key, 2)[1] // "";
}

# The muxy-server processes of this user in a process list, by profile: profile -> [ "pid start" ],
# whatever the app path of the server. $key_of gets pid -> key: "$program\0$profile" from
# muxy_program, or "" for a server that has no key (no app bundle, or not one --socket argument)
# or whose arguments cannot be read. With such a server the answer is undef, because it can be a
# server of any profile.
sub muxy_servers {
  my ($list, $key_of) = @_;
  my (%servers, $unknown);
  for my $pid (sort { $a <=> $b } keys %$list) {
    my $process = $list->{$pid};
    next unless $process->{uid} == $< && basename_of($process->{comm}) eq "muxy-server";
    my $args = $process->{duplicate} ? undef : procargs($pid);
    my ($program, $profile) = $args ? muxy_program($args) : ();
    $key_of->{$pid} = defined $program ? "$program\0$profile" : "";
    if (defined $program) {
      push @{ $servers{$profile} }, "$pid $process->{start}";
    } else {
      $unknown = 1;
    }
  }
  return $unknown ? undef : \%servers;
}

# Asks the server of a profile key one question, with the muxy program of the key and MUXY_DIR
# set to the profile: "agents" runs `activity list --json`, and "sessions" runs `session list --json`.
# `activity list` can start a server. `server status` never does, so it runs first, one time for
# each key (muxy program and profile) in a scan ($up keeps its answer), and the question runs only
# if it found the server. No answer in 10 seconds ends the scan.
sub muxy_ask {
  my ($key, $up, $question) = @_;
  my ($program, $profile) = split /\0/, $key;
  return undef unless -f $program && -x _;
  local $ENV{MUXY_DIR} = $profile;
  alarm(10);
  $up->{$key} //= defined run_capture($program, "server", "status", "--json") ? 1 : 0;
  my $output = !$up->{$key} ? undef
    : $question eq "agents" ? run_capture($program, "activity", "list", "--json")
    : run_capture($program, "session", "list", "--json");
  alarm(0);
  return $output;
}

# What the Muxy server of this profile key says: session -> claude, codex or other. The server
# looks at the foreground programs of each terminal that it owns.
sub muxy_agents {
  my ($key, $up) = @_;
  my $output = muxy_ask($key, $up, "agents");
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

# The live sessions in the output of `muxy session list --json`: { session => 1 }, or undef. The
# output is a JSON array of objects. Only `id` and `status` of each item are used: the items also
# have folder paths. `id` is a session ID, as a string or as a whole number. An item that is not an
# object, a bad ID or the same ID two times gives undef. Only the items with the status "Live" count.
sub live_sessions {
  my ($text) = @_;
  my $list = eval { JSON::PP->new->allow_bignum->decode($text) };
  return undef unless ref($list) eq "ARRAY";
  my (%seen, %live);
  for my $item (@$list) {
    return undef unless ref($item) eq "HASH";
    my $id = $item->{id};
    $id = "$id" if ref($id) eq "Math::BigInt";
    $id = plain_string($id);
    return undef unless canonical_u64($id) && !$seen{$id}++;
    my $status = plain_string($item->{status});
    $live{$id} = 1 if defined $status && $status eq "Live";
  }
  return \%live;
}

# What the Muxy server of this profile key says: its live sessions, or undef.
sub muxy_sessions {
  my ($key, $up) = @_;
  my $output = muxy_ask($key, $up, "sessions");
  return defined $output ? live_sessions($output) : undef;
}

# Asks the servers about the agents of each key in @$agent_keys, in that order, and about the
# live sessions of each key in @$session_keys. The session list of a key runs right after its own
# activity list, so no question to another server runs between them. If that activity list failed
# or could not be used, the session list does not run: session_states cannot use it, and the server
# may have just stopped. A key with no agents gets its session list after that. Returns key ->
# agents and key -> live sessions (undef for no answer).
sub ask_servers {
  my ($agent_keys, $session_keys) = @_;
  my %sessions = map { $_ => 1 } @$session_keys;
  my (%agents, %live, %up);
  for my $key (@$agent_keys) {
    next if exists $agents{$key};
    $agents{$key} = muxy_agents($key, \%up);
    $live{$key} = $agents{$key} ? muxy_sessions($key, \%up) : undef if $sessions{$key};
  }
  $live{$_} = muxy_sessions($_, \%up) for grep { !exists $live{$_} } @$session_keys;
  return (\%agents, \%live);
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

# The shell of a terminal: a process whose parent is the Muxy server and whose program
# is in %SHELLS. A login shell has a leading "-" in its name.
sub is_shell {
  my ($member) = @_;
  my $name = basename_of($member->{comm} // "");
  $name =~ s/\A-//;
  return $member->{ppid} == $member->{muxy} && $SHELLS{$name};
}

# The Muxy terminals of a member list: tty -> { state, sessions, key }. Each tty is one terminal,
# and all its members count, with or without a session: the shell of a Muxy 2.5.0 terminal starts
# with no Muxy values. state: idle only when a known shell is in the foreground and no other
# member is. Anything else is busy: a program, a shell that is not known, or no member in the
# foreground (for example when a program of another user is in front). sessions: the sessions of
# the members, sorted. key: the profile key of the Muxy server of the terminal ($key_of: server
# pid -> key). It is undef if the members name more than one server, or a server that is not in $key_of.
sub terminal_states {
  my ($members, $key_of) = @_;
  my %terminals;
  for my $member (values %$members) {
    my $terminal = $terminals{ $member->{tty} } //= { sessions => {}, servers => {} };
    $terminal->{sessions}{ $member->{session} } = 1 if defined $member->{session};
    $terminal->{servers}{ $member->{muxy} } = 1;
    $terminal->{ is_shell($member) ? "shell" : "program" } = 1 if $member->{front};
  }
  my %states;
  for my $tty (keys %terminals) {
    my $terminal = $terminals{$tty};
    my @servers = keys %{ $terminal->{servers} };
    $states{$tty} = {
      state => $terminal->{shell} && !$terminal->{program} ? "idle" : "busy",
      sessions => [ sort keys %{ $terminal->{sessions} } ],
      key => @servers == 1 ? $key_of->{ $servers[0] } : undef,
    };
  }
  return \%states;
}

# What the terminals of one or more lists from terminal_states say, all lists together.
# conflict: tty -> 1 for a tty with two or more sessions, or with a session that is also on
# another tty. This means that some Muxy values came from another pane. For each profile key
# (not ""): mapped, its sessions; unmapped, its ttys with no session, per list (tty -> state);
# blocked, 1 if one of its ttys is in a conflict.
sub tty_map {
  my (@lists) = @_;
  my (%ttys_of, %sessions_of);
  for my $list (@lists) {
    for my $tty (keys %$list) {
      for my $session (@{ $list->{$tty}{sessions} }) {
        $ttys_of{$session}{$tty} = 1;
        $sessions_of{$tty}{$session} = 1;
      }
    }
  }
  my %conflict;
  for my $tty (keys %sessions_of) {
    my @sessions = keys %{ $sessions_of{$tty} };
    $conflict{$tty} = 1 if @sessions > 1 || grep { keys %{ $ttys_of{$_} } > 1 } @sessions;
  }
  my (%mapped, %unmapped, %blocked);
  for my $index (0 .. $#lists) {
    my $list = $lists[$index];
    for my $tty (keys %$list) {
      my ($key, $sessions) = @{ $list->{$tty} }{qw(key sessions)};
      next unless defined $key && $key ne "";
      if (@$sessions) {
        $mapped{$key}{$_} = 1 for @$sessions;
        $blocked{$key} = 1 if $conflict{$tty};
      } else {
        $unmapped{$key}[$index]{$tty} = $list->{$tty}{state};
      }
    }
  }
  return { conflict => \%conflict, mapped => \%mapped, unmapped => \%unmapped, blocked => \%blocked };
}

# True if two maps tty -> state have the same ttys with the same states.
sub same_ttys {
  my ($one, $two) = @_;
  my $text = sub { my ($ttys) = @_; join("\n", map { "$_ $ttys->{$_}" } sort keys %$ttys) };
  return $text->($one) eq $text->($two);
}

# The checks of one key that the first process list can answer, in a map from tty_map: the key
# has ttys with no session in the first list, and all of them are idle; exactly one server of
# this user has the profile of the key ($servers from muxy_servers); and no tty of the key is in
# a conflict.
sub may_eliminate {
  my ($map, $key, $servers) = @_;
  my $ttys = $map->{unmapped}{$key}[0] // {};
  return %$ttys && !grep({ $_ ne "idle" } values %$ttys) && $servers
    && @{ $servers->{ key_profile($key) } // [] } == 1 && !$map->{blocked}{$key};
}

# The profile keys whose server the scan asks for its live sessions. Only the first process list
# is known when the scan asks, so only may_eliminate decides.
sub session_questions {
  my ($before, $servers_before) = @_;
  my $map = tty_map($before);
  return [ grep { may_eliminate($map, $_, $servers_before) } sort keys %{ $map->{unmapped} } ];
}

# session -> idle or busy, for the F records. $before and $after: the terminals of the two
# process lists, from terminal_states. $servers_before and $servers_after: the servers by profile,
# from muxy_servers. $live: key -> the live sessions of the server, or undef, for the keys of
# session_questions. $agents: key -> what the server said about its agents (muxy_agents), for the
# keys that the scan asked.
#
# A tty with one session, where that session is on no other tty, gives that session its state. A
# tty in a conflict, in either list, gives busy for its sessions. Only the ttys of the first list
# give an F.
#
# A tty with no session gives no F of its own: Muxy gives no tty for a session. The live sessions
# that no tty maps can still be idle by elimination. For each key in $live, all of these must hold
# in both lists: may_eliminate; the server is the same process in both lists; and the ttys of the
# key with no session are the same, with the same states. Every mapped session of the key must be
# live, and the number of live sessions that no tty maps must be the number of ttys with no
# session. Then each of these sessions is idle, whatever terminal it has. An agent, and any other
# program that the shell starts, has the session, so its tty maps. A tty with no session has a bare
# shell, or a program of another user or with a cleared environment, and such a program makes it
# busy. The rule does not hold if the server sees an agent in one of these sessions: no tty maps to
# that session, so that agent has the Muxy values of another pane. Nor does it hold if the server
# was asked about its agents and gave no valid answer. Otherwise these sessions get no F. A session
# that has an F already, or that two keys would give, gets no F from this rule, and nor do the
# other sessions of these keys.
sub session_states {
  my ($before, $after, $servers_before, $servers_after, $live, $agents) = @_;
  my $map = tty_map($before, $after);
  my %states;
  for my $tty (keys %$before) {
    $states{$_} = $map->{conflict}{$tty} ? "busy" : $before->{$tty}{state} for @{ $before->{$tty}{sessions} };
  }
  my %free;
  for my $key (sort keys %$live) {
    my ($was, $now) = map { $_ // {} } @{ $map->{unmapped}{$key} // [] }[0, 1];
    my ($first, $second) = map { $_ ? $_->{ key_profile($key) } // [] : [] } $servers_before, $servers_after;
    next unless may_eliminate($map, $key, $servers_before) && @$second == 1 && $second->[0] eq $first->[0] && same_ttys($was, $now);
    my $sessions = $live->{$key} or next;
    next if grep { !$sessions->{$_} } keys %{ $map->{mapped}{$key} // {} };
    my @unmapped = grep { !$map->{mapped}{$key}{$_} } sort keys %$sessions;
    next unless @unmapped == keys %$was;
    next if exists $agents->{$key} && (!$agents->{$key} || grep { exists $agents->{$key}{$_} } @unmapped);
    $free{$key} = \@unmapped;
  }
  my %count;
  $count{$_} += 1 for keys %states, map { @$_ } values %free;
  for my $key (sort keys %free) {
    next if grep { $count{$_} > 1 } @{ $free{$key} };
    $states{$_} = "idle" for @{ $free{$key} };
  }
  return \%states;
}

# One name from `lsof -F n`, as bytes. Gives undef if the name has a backslash sequence that lsof
# does not write.
sub lsof_name {
  my ($text) = @_;
  my $name = "";
  while ($text =~ /\G(?:([^\\]+)|\\x([0-9a-fA-F]{2})|\\([\\bfnrt]))/gc) {
    $name .= defined $1 ? $1 : defined $2 ? chr(hex($2)) : $LSOF_ESCAPE{$3};
  }
  return (pos($text) // 0) == length($text) ? $name : undef;
}

# The files that a process holds open, from one lsof call: { cwd => path or undef, names => [paths] }.
# lsof writes the real path of a file. A name with an escape that lsof_name does not know is left
# out, and the cwd is then undef. The answer is undef if lsof fails, or prints nothing, or does not
# print the process that was asked for.
sub open_files {
  my ($pid) = @_;
  my $output = run_capture("/usr/sbin/lsof", "-a", "-n", "-P", "-w", "-p", $pid, "-F", "fn");
  return undef unless defined $output;
  my ($seen_process, $fd, @cwd, @names);
  for my $line (split /\n/, $output) {
    my ($field, $value) = (substr($line, 0, 1), substr($line, 1));
    if ($field eq "p") {
      return undef unless $value eq $pid && !$seen_process++;
    } elsif ($field eq "f") {
      $fd = $value;
    } elsif ($field eq "n" && defined $fd) {
      my $name = lsof_name($value);
      if ($fd eq "cwd") {
        push @cwd, $name;
      } elsif (defined $name) {
        push @names, $name;
      }
    }
  }
  return undef unless $seen_process;
  return { cwd => @cwd == 1 ? $cwd[0] : undef, names => \@names };
}

# The conversation of a Codex agent: the one lock file that the process holds open in
# <Codex home>/thread-writer-locks and that has a marker in <Codex home>/tui-thread-reference-capabilities.
# Returns ("ok", ID), ("none"), ("many"), ("unknown-home") or ("failed"). The home is resolved to a real
# path first, because lsof gives real paths. The marker is checked with lstat and is never opened.
sub codex_lock {
  my ($agent, $files) = @_;
  my $home = codex_home($agent->{args}{env});
  my $real = defined $home ? resolve_folder($home, undef) : undef;
  return ("unknown-home") unless defined $real;
  return ("failed") unless $files;
  my $locks = "$real/thread-writer-locks/";
  my %held;
  for my $name (@{ $files->{names} }) {
    next unless index($name, $locks) == 0;
    my ($id) = substr($name, length($locks)) =~ /\A($UUID)\.lock\z/;
    $held{$id} = 1 if defined $id && $id eq lc($id);
  }
  my @marked = grep { my @marker = lstat("$real/tui-thread-reference-capabilities/$_"); scalar(@marker) } sort keys %held;
  return ("none") unless @marked;
  return ("many") if @marked > 1;
  return ("ok", $marked[0]);
}

# yes, no or unknown: is the agent in the starting folder of its pane? The panes are the ones of its
# Muxy session in the Muxy data. The real paths are compared. The answer is unknown without a folder of
# the agent, without a starting folder, with two different starting folders, or with a folder that has
# no real path.
sub same_folder {
  my ($agent, $files, $folders_by_session) = @_;
  my %starts;
  for my $folder (keys %{ $folders_by_session->{ $agent->{session} } // {} }) {
    my $real = resolve_folder($folder, undef);
    return "unknown" unless defined $real;
    $starts{$real} = 1;
  }
  my $cwd = $files && defined $files->{cwd} ? resolve_folder($files->{cwd}, undef) : undef;
  return "unknown" unless defined $cwd && keys(%starts) == 1;
  return $starts{$cwd} ? "yes" : "no";
}

sub collect {
  my (%hook) = @_;
  print "V\t6\n";
  # The folder list is read before anything else, also if there is nothing to scan.
  my $folders = read_folder_list();
  my %row;
  for my $index (0 .. $#$folders) {
    my $real = resolve_folder($folders->[$index], $ENV{HOME});
    $row{$real} //= $index if defined $real;
  }
  # Muxy runs this program on the server of the page's project. With no Muxy panes
  # there, no pane can match, so the program stops before it reads the processes.
  my %folders_by_session;
  unless (read_profiles(\%folders_by_session)) {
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
  # The row of the first list folder that is the config folder of the agent, or "-".
  for my $pid (@pids) {
    my $agent = $agents{$pid};
    my $folder = $agent->{kind} eq "claude" ? claude_config_folder($agent->{args}{env}) : codex_home($agent->{args}{env});
    my $real = defined $folder ? resolve_folder($folder, undef) : undef;
    print join("\t", "K", $pid, defined $real && defined $row{$real} ? $row{$real} : "-"), "\n";
  }
  # The files that each agent holds open: the lock of a Codex agent and the folder of an agent come from them.
  my %files = map { $_ => open_files($_) } @pids;
  for my $pid (grep { $agents{$_}{kind} eq "codex" && $agents{$_}{role} eq "screen" } @pids) {
    my $agent = $agents{$pid};
    $agent->{lock} = join("\t", codex_lock($agent, $files{$pid}));
    print "L\t$pid\t$agent->{lock}\n";
  }
  print map { "P\t$_\t" . same_folder($agents{$_}, $files{$_}, \%folders_by_session) . "\n" } @pids;
  $hook{after_reads}->() if $hook{after_reads};
  # Each server answers only for the terminals that it started.
  my %profiles;
  my $servers_before = muxy_servers($before, \%profiles);
  my $terminals_before = terminal_states($members, \%profiles);
  # The live sessions are asked before the second process list, so that the checks on that list cover the answer.
  my ($answers, $live) = ask_servers(
    [ grep { $_ ne "" } map { $profiles{ $agents{$_}{muxy} } // "" } @pids ], session_questions($terminals_before, $servers_before),
  );
  my $after = process_list();
  unless ($after) {
    print "X\tps\nZ\tend\n";
    return;
  }
  my $after_members = terminal_processes($after);
  my %after_profiles;
  my $servers_after = muxy_servers($after, \%after_profiles);
  my $states = session_states($terminals_before, terminal_states($after_members, \%after_profiles), $servers_before, $servers_after, $live, $answers);
  print map { "F\t$_\t$states->{$_}\n" } sort keys %$states;
  # Each Muxy terminal has one session and one tty. If one session is in two
  # terminals, or two sessions are in one, some Muxy values came from another pane.
  my (%ttys, %sessions);
  my @members = (values %$members, values %$after_members);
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
    my ($key, $session) = ($profiles{ $agent->{muxy} } // "", $agent->{session});
    my $kind = $answers->{$key} ? $answers->{$key}{$session} // next : "unknown";
    $kind = "unknown" if $lost{$key}{$kind};
    $seen{$session} = !defined $seen{$session} || $seen{$session} eq $kind ? $kind : "other";
  }
  print map { "G\t$_\t$seen{$_}\n" } sort keys %seen;
  for my $pid (@pids) {
    my $agent = $agents{$pid};
    print "W\t$pid\n" if keys %{ $ttys{ $agent->{session} } } > 1 || keys %{ $sessions{ $agent->{tty} } } > 1;
    my $same = !changed($agent, $after->{$pid}, $pid) && in_terminal($pid, $after)
      && !grep({ changed($members->{$_}, $after->{$_}, $_) } @{ $agent->{links} })
      && (!defined $agent->{record} || session_record($pid, $agent->{args}{env}) eq $agent->{record})
      && (!defined $agent->{lock} || join("\t", codex_lock($agent, open_files($pid))) eq $agent->{lock});
    print "R\t$pid\n" unless $same;
  }
  print "Z\tend\n";
}

collect() unless caller;
1;
