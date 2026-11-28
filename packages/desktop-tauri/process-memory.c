#include <libproc.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

extern pid_t responsibility_get_pid_responsible_for_pid(pid_t pid);

int main(int argc, char **argv) {
    for (int index = 1; index < argc; index++) {
        pid_t pid = (pid_t)strtol(argv[index], NULL, 10);
        struct rusage_info_v4 info;
        pid_t owner = responsibility_get_pid_responsible_for_pid(pid);
        if (proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&info) == 0) {
            printf("%d %d %llu\n", pid, owner, info.ri_phys_footprint);
        } else {
            printf("%d %d -1\n", pid, owner);
        }
    }
    return 0;
}
