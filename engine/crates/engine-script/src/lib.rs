//! Compiles versioned, game-authored event rules to bounded match-and-emit instructions.
//! The VM is stateless: an event mask and a program always yield the same cue.

pub const MAX_SOURCE_BYTES: usize = 4096;
pub const MAX_INSTRUCTIONS: usize = 32;
pub const MAX_KEY_BYTES: usize = 48;
pub const MERIDIAN_SOURCE: &str = include_str!("../../../../games/slipstream/assets/scripts/meridian.rules");

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Cue {
    pub key: String,
    pub duration_ms: u16,
    pub priority: u8,
}

/// Each rule compiles to one instruction. Required flags must all be present,
/// and any forbidden flag suppresses emission.
#[derive(Clone, Debug, Eq, PartialEq)]
struct EmitWhen {
    require: u32,
    forbid: u32,
    cue: Cue,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Program {
    code: Vec<EmitWhen>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompileError {
    /// 1-based source position, or 0 for a program-wide limit.
    pub line: usize,
    pub message: &'static str,
}

fn event_mask(expression: &str) -> Result<u32, &'static str> {
    let mut mask = 0;
    for term in expression.split('+') {
        let flag = match term {
            "impact" => 1,
            "lap" => 2,
            "finish" => 4,
            "boost" => 8,
            "recharge" => 16,
            _ => return Err("unknown event"),
        };
        if mask & flag != 0 {
            return Err("duplicate event in condition");
        }
        mask |= flag;
    }
    Ok(mask)
}

fn instruction(words: &[&str]) -> Result<EmitWhen, &'static str> {
    let (require, forbid, key, duration, priority) = match words {
        ["on", cond, "emit", key, duration, priority] => {
            (event_mask(cond)?, 0, key, duration, priority)
        }
        ["on", cond, "unless", blocked, "emit", key, duration, priority] => (
            event_mask(cond)?,
            event_mask(blocked)?,
            key,
            duration,
            priority,
        ),
        _ => return Err("expected on EVENTS [unless EVENTS] emit KEY MILLISECONDS PRIORITY"),
    };
    if require & forbid != 0 {
        return Err("condition requires and forbids the same event");
    }
    if key.is_empty()
        || key.len() > MAX_KEY_BYTES
        || !key.as_bytes()[0].is_ascii_alphabetic()
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'.' || b == b'-')
    {
        return Err("invalid localization key");
    }
    let duration_ms = duration
        .parse::<u16>()
        .map_err(|_| "duration must be a whole number of milliseconds")?;
    if !(100..=10000).contains(&duration_ms) {
        return Err("duration must be between 100 and 10000 milliseconds");
    }
    let priority: u8 = priority
        .parse()
        .map_err(|_| "priority must be an integer in 0..255")?;
    Ok(EmitWhen {
        require,
        forbid,
        cue: Cue {
            key: (*key).to_owned(),
            duration_ms,
            priority,
        },
    })
}

impl Program {
    pub fn compile(source: &str) -> Result<Self, CompileError> {
        if source.len() > MAX_SOURCE_BYTES {
            return Err(CompileError {
                line: 0,
                message: "source exceeds byte limit",
            });
        }
        let mut header = false;
        let mut code = Vec::new();
        for (index, raw) in source.lines().enumerate() {
            let line = raw.split('#').next().unwrap_or("").trim();
            if line.is_empty() {
                continue;
            }
            let error = |message| CompileError {
                line: index + 1,
                message,
            };
            if !header {
                if line != "PLITZ-RULES 1" {
                    return Err(error("expected PLITZ-RULES 1"));
                }
                header = true;
                continue;
            }
            if code.len() == MAX_INSTRUCTIONS {
                return Err(error("instruction limit exceeded"));
            }
            let words: Vec<_> = line.split_ascii_whitespace().take(9).collect();
            code.push(instruction(&words).map_err(error)?);
        }
        if code.is_empty() {
            return Err(CompileError {
                line: 0,
                message: "a program must contain at least one instruction",
            });
        }
        Ok(Self { code })
    }

    pub fn meridian() -> Self {
        Self::compile(MERIDIAN_SOURCE).expect("validated Meridian race program")
    }

    /// Reload commits only after the entire source and its bounds have been checked.
    pub fn reload(&mut self, source: &str) -> Result<(), CompileError> {
        *self = Self::compile(source)?;
        Ok(())
    }

    /// At most 32 instructions; no allocations, callbacks, jumps or mutable host state.
    /// Tied priorities resolve to the first matching source instruction.
    pub fn describe(&self, events: u32) -> Option<&Cue> {
        let mut selected: Option<&Cue> = None;
        for op in &self.code {
            if events & op.require == op.require
                && events & op.forbid == 0
                && selected.is_none_or(|best| op.cue.priority > best.priority)
            {
                selected = Some(&op.cue);
            }
        }
        selected
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_game_prioritizes_finish_and_suppresses_incidental_cues() {
        let rules = Program::meridian();
        assert_eq!(rules.describe(2 | 4 | 8).unwrap().key, "eventFinish");
        assert_eq!(rules.describe(1 | 16).unwrap().key, "eventImpact");
        assert_eq!(rules.describe(16).unwrap().key, "eventRecharge");
        assert_eq!(rules.describe(0), None);
    }

    #[test]
    fn compiles_combined_conditions_and_preserves_source_tie_break() {
        let rules = Program::compile("PLITZ-RULES 1\non boost+recharge unless finish emit first 100 4\non boost emit second 500 4").unwrap();
        assert_eq!(rules.describe(8 | 16).unwrap().key, "first");
        assert_eq!(rules.describe(8 | 16 | 4).unwrap().key, "second");
        assert_eq!(rules.describe(16), None);
    }

    #[test]
    fn source_and_instruction_budgets_are_enforced_and_reload_is_atomic() {
        let mut rules = Program::meridian();
        let accepted = rules.clone();
        for bad in [
            "PLITZ-RULES 9\non lap emit a 150 1".to_owned(),
            "PLITZ-RULES 1\non lap unless lap emit a 150 1".to_owned(),
            "PLITZ-RULES 1\non warp emit a 150 1".to_owned(),
            "PLITZ-RULES 1\non lap emit ? 150 1".to_owned(),
            format!(
                "PLITZ-RULES 1\n{}",
                "on lap emit valid 100 1\n".repeat(MAX_INSTRUCTIONS + 1)
            ),
            "X".repeat(MAX_SOURCE_BYTES + 1),
        ] {
            assert!(rules.reload(&bad).is_err());
            assert_eq!(rules, accepted);
        }
        rules
            .reload("PLITZ-RULES 1\non lap emit replacement 700 85")
            .unwrap();
        assert_eq!(rules.describe(2).unwrap().key, "replacement");
    }
}
