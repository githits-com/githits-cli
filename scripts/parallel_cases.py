"""Run independent smoke cases concurrently.

Most of a comparison run is spent starting the TypeScript CLI, so one case at
a time leaves the other cores idle. Every group shares one case pool: a pool
per group would start several times more processes than there are cores and
push the CLIs past their own probe deadlines.
"""

from concurrent.futures import ThreadPoolExecutor, as_completed
import os

_cases = ThreadPoolExecutor(os.cpu_count())


def each_case(check, cases):
    """Run check(*case) for every case and raise the first failure in order."""
    for _ in _cases.map(lambda case: check(*case), cases):
        pass


def run_groups(groups):
    """Run the (function, *arguments) groups side by side. Never call this from a case."""
    with ThreadPoolExecutor(len(groups)) as pool:
        for group in as_completed([pool.submit(*group) for group in groups]):
            group.result()
