"""Parser for Alpha Mini .ubx (ubx-mini) action files.

Format derived from com.ubtrobot.ubx.* in ActionProvider.apk.
All integers are little-endian int32.
"""
import struct
import sys


class Reader:
    def __init__(self, data, pos=0):
        self.d = data
        self.p = pos

    def u32(self):
        v = struct.unpack_from("<i", self.d, self.p)[0]
        self.p += 4
        return v

    def take(self, n):
        v = self.d[self.p:self.p + n]
        self.p += n
        return v

    def byte(self):
        v = self.d[self.p]
        self.p += 1
        return v


def read_ports(r, total):
    ports = []
    if total > 0:
        dup = r.u32()
        assert dup == total, (dup, total)
        count = r.u32()
        for _ in range(count):
            plen = r.u32()
            Port = read_port(Reader(r.take(plen)))
            ports.append(Port)
    return ports


def read_port(r):
    mlen = r.u32()
    assert mlen == len(r.d), (mlen, len(r.d))
    pid = r.u32()
    direction = r.byte()
    data_type = r.u32()
    ptype = r.u32()
    data_len = r.u32()
    data = r.take(data_len)
    flag = r.byte()
    name = r.take(40)
    return dict(id=pid, direction=direction, data_type=data_type, type=ptype,
                data=data, flag=flag, name=name)


def read_lines(r, total):
    lines = []
    if total > 0:
        assert r.u32() == total
        count = r.u32()
        for _ in range(count):
            llen = r.u32()
            lr = Reader(r.take(llen))
            assert lr.u32() == llen
            lines.append(dict(out_block=lr.u32(), out_port=lr.u32(),
                              in_block=lr.u32(), in_port=lr.u32()))
    return lines


def read_frame(r, ftype):
    mlen = r.u32()
    assert mlen == len(r.d), (mlen, len(r.d))
    fid = r.u32()
    run_time = r.u32()
    halt_time = r.u32()
    desc = r.take(60)
    extras_len = r.u32()
    assert r.u32() == extras_len
    extra = r.take(extras_len - 4)
    motors = []
    extra = extra
    if ftype in (1, 6, 7, 8):
        for i in range(0, len(extra) // 8 * 8, 8):
            mid, val = struct.unpack_from("<ii", extra, i)
            motors.append((mid, val))
    return dict(id=fid, run_time=run_time, halt_time=halt_time,
                desc=desc, raw_extra=extra, motors=motors, ftype=ftype)


def read_group(r, gtype):
    mlen = r.u32()
    assert mlen == len(r.d), (mlen, len(r.d))
    gid = r.u32()
    start = r.u32()
    end = r.u32()
    desc = r.take(60)
    count = r.u32()
    frames = []
    for _ in range(count):
        flen = r.u32()
        frames.append(read_frame(Reader(r.take(flen)), gtype))
    return dict(id=gid, start=start, end=end, desc=desc, frames=frames)


def read_group_layer(r, ltype):
    mlen = r.u32()
    assert mlen == len(r.d), (mlen, len(r.d))
    count = r.u32()
    groups = []
    for _ in range(count):
        glen = r.u32()
        groups.append(read_group(Reader(r.take(glen)), ltype))
    return dict(type=ltype, groups=groups)


def read_motion_layer(r):
    mlen = r.u32()
    assert mlen == len(r.d), (mlen, len(r.d))
    count = r.u32()
    time_layer = None
    layers = []
    for _ in range(count):
        etype = r.u32()
        elen = r.u32()
        body = Reader(r.take(elen))
        if etype == 0:
            time_layer = dict(time_scale=body.u32(), time=body.u32())
        else:
            layers.append(read_group_layer(body, etype))
    return dict(time=time_layer, layers=layers)


def read_block(r):
    mlen = r.u32()
    assert mlen == len(r.d), (mlen, len(r.d))
    port_total = r.u32()
    ports = read_ports(r, port_total)
    x = r.u32()
    y = r.u32()
    title = r.take(100)
    desc = r.take(100)
    bid = r.u32()
    btype = r.u32()
    link = r.u32()
    layer = None
    if r.p < len(r.d):
        llen = r.u32()
        assert llen == len(r.d) - r.p, (llen, len(r.d) - r.p)
        body = Reader(r.take(llen))
        if btype == 0:
            layer = read_motion_layer(body)
    return dict(id=bid, type=btype, link=link, x=x, y=y, title=title,
                desc=desc, ports=ports, layer=layer)


def read_page(r):
    mlen = r.u32()
    assert mlen == len(r.d), (mlen, len(r.d))
    pid = r.u32()
    port_total = r.u32()
    ports = read_ports(r, port_total)
    line_total = r.u32()
    lines = read_lines(r, line_total)
    block_total = r.u32()
    blocks = []
    if block_total > 0:
        assert r.u32() == block_total
        count = r.u32()
        for _ in range(count):
            blen = r.u32()
            blocks.append(read_block(Reader(r.take(blen))))
    return dict(id=pid, ports=ports, lines=lines, blocks=blocks)


def parse(path):
    data = open(path, "rb").read()
    r = Reader(data)
    total = r.u32()
    assert total == len(data), (total, len(data))
    header = r.take(9)
    version = r.u32()
    extras = r.u32() if version >= 2 else 0
    pages_total = r.u32()
    pages = []
    if pages_total > 0:
        assert r.u32() == pages_total
        count = r.u32()
        for _ in range(count):
            plen = r.u32()
            pages.append(read_page(Reader(r.take(plen))))
    events_total = r.u32()
    events = []
    if events_total > 0:
        assert r.u32() == events_total
        count = r.u32()
        for _ in range(count):
            etype = r.u32()
            elen = r.u32()
            events.append(dict(type=etype, raw=r.take(elen)))
    assert r.p == len(data), (r.p, len(data))
    return dict(header=header, version=version, extras=extras, pages=pages, events=events)


def dump(path):
    f = parse(path)
    print(f"{path}: header={f['header']!r} version={f['version']} pages={len(f['pages'])} events={len(f['events'])}")
    for p in f["pages"]:
        print(f" page id={p['id']} ports={len(p['ports'])} lines={len(p['lines'])} blocks={len(p['blocks'])}")
        for b in p["blocks"]:
            print(f"  block id={b['id']} type={b['type']} link={b['link']} title={b['title'].rstrip(chr(0).encode())!r} ports={len(b['ports'])}")
            layer = b["layer"]
            if layer:
                print(f"   time={layer['time']} layers={[(l['type'], len(l['groups'])) for l in layer['layers']]}")
                for l in layer["layers"]:
                    for g in l["groups"]:
                        print(f"    group id={g['id']} start={g['start']} end={g['end']} frames={len(g['frames'])}")
                        for fr in g["frames"]:
                            print(f"     frame id={fr['id']} run={fr['run_time']} halt={fr['halt_time']} "
                                  f"extra={len(fr['raw_extra'])} hex={fr['raw_extra'][:32].hex()} "
                                  f"motors={fr['motors']}")


if __name__ == "__main__":
    for p in sys.argv[1:]:
        dump(p)
