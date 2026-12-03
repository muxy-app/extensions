# Vagrant for Muxy

A Muxy extension that monitors every Vagrant machine on your computer (the ones
`vagrant global-status` lists) that runs in VirtualBox.

- Panel with each machine's name, Vagrant ID, directory, OS, CPUs, memory and **live** state
  (read from VirtualBox, not Vagrant's cached state)
- Forwarded ports as labelled chips (SSH, Postgres, EPAS); host ports used by two running machines turn red
- SSH, Up, Reload, Provision and Destroy open in a terminal tab so you see the output
- Halt and Suspend run in the background
- Prune removes stale entries (`vagrant global-status --prune`)
- Status bar shows how many machines are up, and a notification appears when one starts or stops

Requires `vagrant` and `VBoxManage` on your `PATH`.

## Install

In Muxy, open Settings → Extensions, choose Load Unpacked, and pick this folder.
