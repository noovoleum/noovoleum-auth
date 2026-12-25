# probe.py  builder copy only: adds prints (and PROBE_PAD padding) to the original "stopped sink" proof.
p="test/proofs.test.ts"; t=open(p).read()
a="""    const stopped = `f7stopped${tag}`\n"""
b="""    expect(await runDetections({ sinks: [stopped, `f7behind${tag}`, `f7current${tag}`] })).toMatchObject({ sinkLag: 1 })\n"""
assert t.count(a)==1 and t.count(b)==1
t=t.replace(a,a+"""    console.log("PROBE before: head", await head(), "rows without a number yet", (await q(`select count(*)::int n from event_outbox where seq is null`))[0].n)
    if (process.env.PROBE_PAD) {
      await flush()
      const h = await head(); let edge = 10; while (edge < h + 3) edge *= 10
      await db.query(`insert into event_outbox(event_id,seq,at,class,type,schema,subject,subject_version,org_path,data)
        select gen_random_uuid(),null,clock_timestamp(),'audit','test.f7',1,'test:pad:'||i,1,'{}','{}' from generate_series(1,${edge - 2 - h}) i`)
      await flush()
    }
""")
t=t.replace(b,"""    {
      const pick = async (order: string) => (await q(`select seq::text, floor(extract(epoch from clock_timestamp()-at))::int age from event_outbox where seq is not null and seq > $1 order by ${order} limit 1`, [oldest - 1]))[0]
      console.log("PROBE counter", await head(), "cursor", oldest - 1, "bare seq picks", JSON.stringify(await pick("seq")), "column picks", JSON.stringify(await pick("event_outbox.seq")))
    }
"""+b)
open(p,"w").write(t)
