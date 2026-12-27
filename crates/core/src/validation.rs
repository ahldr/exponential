pub const MAX_RANK_BYTES: usize = 64;
pub const MAX_EFFORT_BYTES: usize = 16;

pub fn valid_rank(rank: &str) -> bool {
    !rank.is_empty()
        && rank.len() <= MAX_RANK_BYTES
        && rank.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

pub fn valid_effort(effort: &str) -> bool {
    let Some((hours, minutes)) = effort.split_once(':') else {
        return false;
    };
    !effort.is_empty()
        && effort.len() <= MAX_EFFORT_BYTES
        && !hours.is_empty()
        && hours.len() <= 6
        && hours.bytes().all(|byte| byte.is_ascii_digit())
        && minutes.len() == 2
        && minutes.bytes().all(|byte| byte.is_ascii_digit())
        && !minutes.parse::<u8>().is_ok_and(|value| value >= 60)
}

pub fn valid_energy(value: &str) -> bool {
    matches!(value, "low" | "medium" | "high")
}

pub fn reserved_property_name(name: &str) -> bool {
    matches!(
        name.to_ascii_uppercase().as_str(),
        "ID" | "EXP_SCHEMA" | "END"
    )
}

pub fn valid_managed_property_value(name: &str, value: &str) -> bool {
    match name.to_ascii_uppercase().as_str() {
        "EXP_SCHEMA" => value == "1",
        "EXP_TYPE" => crate::EntityKind::parse(value).is_some(),
        "EXP_RANK" => valid_rank(value),
        "EXP_ENERGY" => valid_energy(value),
        "EXP_TEMPLATE" => ["task", "project", "note"].contains(&value),
        "EFFORT" => value.is_empty() || valid_effort(value),
        _ => true,
    }
}
