"""Generate the short local alert. No external sound assets."""
import math, struct, wave
with wave.open('Chime.wav','wb') as out:
    out.setparams((1,2,24000,0,'NONE','NONE'))
    def sample(i):
        t=i/24000
        value=0
        for hz,start in [(784,0),(1047,.09)]:
            u=t-start
            if u>=0:
                value+=min(1,u/.005)*math.exp(-u*22)*math.sin(2*math.pi*hz*u)
        return int(5800*value)
    out.writeframes(b''.join(struct.pack('<h',sample(i)) for i in range(11040)))
