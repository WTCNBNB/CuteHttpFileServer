"""Add the paste board to the CHFS notice while keeping the existing notice."""

import argparse
import base64
import os
from pathlib import Path
import re
import stat
import tempfile

SOURCE = Path(__file__).resolve().parent
START = "<!-- CHFS paste board start -->"
END = "<!-- CHFS paste board end -->"
NOTICE = re.compile(r"^(html\.notice[ \t]*=[ \t]*)([^\r\n]*)", re.MULTILINE)


def board_markup():
    script = base64.b64encode((SOURCE / "board.js").read_bytes()).decode("ascii")
    html = "".join(line.strip() for line in (SOURCE / "board.html").read_text().splitlines())
    return START + html + f'<script src="data:text/javascript;base64,{script}"></script>' + END


def with_board(config):
    notices = list(NOTICE.finditer(config))
    if len(notices) != 1:
        raise ValueError("需要在 CHFS 配置里保留一条 html.notice 配置。")
    notice = notices[0]
    value = notice[2].strip()
    if value.startswith("`") != value.endswith("`"):
        raise ValueError("html.notice 必须为单行，HTML 需要用反引号包裹。")
    if value.startswith("`"):
        html = value[1:-1]
    else:
        from html import escape

        html = escape(value)
    if START in html or END in html:
        if html.count(START) != 1 or html.count(END) != 1 or html.index(START) > html.index(END):
            raise ValueError("已有粘贴板标记不完整。")
        html = html[:html.index(START)] + html[html.index(END) + len(END):]
    return config[:notice.start(2)] + "`" + html + board_markup() + "`" + config[notice.end(2):]


def install(config_path):
    original = config_path.read_bytes()
    updated = with_board(original.decode("utf-8")).encode("utf-8")
    if original == updated:
        return False
    backup = config_path.with_name(config_path.name + ".before-paste-board")
    if not backup.exists():
        fd = os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as file:
            file.write(original)
    mode = stat.S_IMODE(config_path.stat().st_mode)
    with tempfile.NamedTemporaryFile(dir=config_path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(updated)
            file.flush()
            os.fsync(file.fileno())
            temporary.chmod(mode)
            if config_path.read_bytes() != original:
                raise ValueError("配置在安装过程中发生了变化，请重新运行。")
            temporary.replace(config_path)
        finally:
            temporary.unlink(missing_ok=True)
    return True


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("configuration", type=Path)
    args = parser.parse_args()
    try:
        changed = install(args.configuration.expanduser().resolve(strict=True))
    except (ValueError, OSError) as error:
        parser.exit(1, f"{error}\n")
    print("已安装粘贴板。" if changed else "粘贴板已是当前版本。")
