# Self-checks. Run inside the container: python test_main.py
from types import SimpleNamespace

from main import cpu_percent, port_map


def sample(total, pre_total, system, pre_system, cpus=4):
    return {
        "cpu_stats": {"cpu_usage": {"total_usage": total}, "system_cpu_usage": system, "online_cpus": cpus},
        "precpu_stats": {"cpu_usage": {"total_usage": pre_total}, "system_cpu_usage": pre_system},
    }


assert cpu_percent(sample(150, 100, 1100, 1000)) == 200.0  # 50/100 of system time × 4 cores = 2 full cores
assert cpu_percent(sample(100, 100, 1100, 1000)) == 0.0  # idle
assert cpu_percent(sample(150, 100, 1000, 1000)) == 0.0  # no system delta: no divide-by-zero
assert cpu_percent({"cpu_stats": {"cpu_usage": {"total_usage": 5}, "system_cpu_usage": 10, "online_cpus": 2},
                    "precpu_stats": {}}) == 100.0  # first sample has empty precpu_stats

running = SimpleNamespace(status="running", attrs={}, ports={
    "80/tcp": [{"HostIp": "0.0.0.0", "HostPort": "8080"}, {"HostIp": "::", "HostPort": "8080"}],  # IPv4 + IPv6 twin
    "53/udp": [{"HostIp": "0.0.0.0", "HostPort": "53"}],
    "9000/tcp": None,  # exposed but not published
})
assert port_map(running) == [{"host": 53, "proto": "udp", "target": 53}, {"host": 8080, "proto": "tcp", "target": 80}]

stopped = SimpleNamespace(status="exited", ports={}, attrs={"HostConfig": {"PortBindings": {
    "443/tcp": [{"HostIp": "", "HostPort": "8443"}],
    "5000/tcp": [{"HostIp": "", "HostPort": ""}],  # random port: unknown until started
}}})
assert port_map(stopped) == [{"host": 8443, "proto": "tcp", "target": 443}]
assert port_map(SimpleNamespace(status="created", ports={}, attrs={"HostConfig": {"PortBindings": None}})) == []
print("ok")
