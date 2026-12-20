# Self-check for cpu_percent. Run inside the container: python test_cpu.py
from main import cpu_percent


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
print("ok")
