//! User-defined categorization rules: an AND/OR condition tree plus actions, applied by priority.
//! Regular expressions use the `regex` crate (linear time, size-limited), so a rule can't hang the app.

use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Node {
    All { all: Vec<Node> },
    Any { any: Vec<Node> },
    Cond(Cond),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Cond {
    pub field: Field,
    pub op: Op,
    #[serde(default)]
    pub value: serde_json::Value,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Field {
    Merchant,
    Description,
    /// Absolute amount in minor units.
    Amount,
    /// "in" or "out".
    Direction,
    Account,
    Institution,
    /// Transaction type (income, expense, transfer, …).
    Kind,
    Date,
    Category,
    /// Any of the listed words appears in the description or merchant.
    Keywords,
    /// Frequency of the merchant's recurring series (monthly, annual, …).
    Recurring,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Op {
    Is,
    IsNot,
    Contains,
    NotContains,
    StartsWith,
    EndsWith,
    Matches,
    AnyOf,
    Eq,
    Gt,
    Gte,
    Lt,
    Lte,
    Between,
    Before,
    After,
    DayOfMonth,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Actions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merchant: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exclude: Option<bool>,
}

/// What a rule sees of a transaction.
#[derive(Debug, Default)]
pub struct Ctx<'a> {
    pub description: &'a str,
    pub merchant: Option<&'a str>,
    pub amount: i64,
    pub account_id: &'a str,
    pub institution: Option<&'a str>,
    pub kind: &'a str,
    pub date: &'a str,
    pub category_id: Option<i64>,
    pub recurring: Option<&'a str>,
}

/// A rule with its regular expressions compiled.
pub struct Compiled {
    pub id: i64,
    pub root: Node,
    pub actions: Actions,
    regexes: Vec<Regex>,
}

const MAX_DEPTH: usize = 8;
const MAX_CONDS: usize = 64;

fn walk<'a>(n: &'a Node, depth: usize, out: &mut Vec<&'a Cond>) -> Result<()> {
    if depth > MAX_DEPTH {
        return Err(Error::Invalid("Rules can be nested at most 8 levels deep.".into()));
    }
    match n {
        Node::All { all: v } | Node::Any { any: v } => v.iter().try_for_each(|c| walk(c, depth + 1, out)),
        Node::Cond(c) => {
            out.push(c);
            if out.len() > MAX_CONDS {
                return Err(Error::Invalid("A rule can have at most 64 conditions.".into()));
            }
            Ok(())
        }
    }
}

fn regex(pattern: &str) -> Result<Regex> {
    RegexBuilder::new(pattern)
        .case_insensitive(true)
        .size_limit(1 << 20)
        .dfa_size_limit(1 << 20)
        .build()
        .map_err(|e| Error::Invalid(format!("The regular expression is not valid: {e}")))
}

/// Validates and compiles a rule. Fails with a message the user can act on.
pub fn compile(id: i64, conditions: &str, actions: &str) -> Result<Compiled> {
    let root: Node = serde_json::from_str(conditions).map_err(|e| Error::Invalid(format!("The rule's conditions are not valid: {e}")))?;
    let actions: Actions = serde_json::from_str(actions).map_err(|e| Error::Invalid(format!("The rule's actions are not valid: {e}")))?;
    let mut conds = Vec::new();
    walk(&root, 0, &mut conds)?;
    let mut regexes = Vec::new();
    for c in conds {
        if c.op == Op::Matches {
            regexes.push(regex(c.value.as_str().ok_or_else(|| Error::Invalid("A pattern must be text.".into()))?)?);
        }
    }
    Ok(Compiled { id, root, actions, regexes })
}

fn text_op(op: Op, hay: &str, v: &serde_json::Value, rx: &mut std::slice::Iter<'_, Regex>) -> bool {
    let h = hay.to_lowercase();
    let s = v.as_str().unwrap_or_default().to_lowercase();
    match op {
        Op::Is | Op::Eq => h == s,
        Op::IsNot => h != s,
        Op::Contains => h.contains(&s),
        Op::NotContains => !h.contains(&s),
        Op::StartsWith => h.starts_with(&s),
        Op::EndsWith => h.ends_with(&s),
        Op::Matches => rx.next().is_some_and(|r| r.is_match(hay)),
        Op::AnyOf => v.as_array().is_some_and(|a| a.iter().filter_map(|x| x.as_str()).any(|x| h == x.to_lowercase())),
        _ => false,
    }
}

fn num(v: &serde_json::Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))
}

fn num_op(op: Op, x: i64, v: &serde_json::Value) -> bool {
    match op {
        Op::Eq | Op::Is => num(v) == Some(x),
        Op::IsNot => num(v) != Some(x),
        Op::Gt => num(v).is_some_and(|n| x > n),
        Op::Gte => num(v).is_some_and(|n| x >= n),
        Op::Lt => num(v).is_some_and(|n| x < n),
        Op::Lte => num(v).is_some_and(|n| x <= n),
        Op::Between => v.as_array().is_some_and(|a| a.len() == 2 && num(&a[0]).zip(num(&a[1])).is_some_and(|(lo, hi)| lo <= x && x <= hi)),
        _ => false,
    }
}

fn cond(c: &Cond, t: &Ctx, rx: &mut std::slice::Iter<'_, Regex>) -> bool {
    match c.field {
        Field::Description => text_op(c.op, t.description, &c.value, rx),
        Field::Merchant => text_op(c.op, t.merchant.unwrap_or_default(), &c.value, rx),
        Field::Institution => text_op(c.op, t.institution.unwrap_or_default(), &c.value, rx),
        Field::Recurring => text_op(c.op, t.recurring.unwrap_or_default(), &c.value, rx),
        Field::Account | Field::Kind => {
            let x = if c.field == Field::Account { t.account_id } else { t.kind };
            match c.op {
                Op::AnyOf => c.value.as_array().is_some_and(|a| a.iter().any(|v| v.as_str() == Some(x))),
                Op::IsNot => c.value.as_str() != Some(x),
                _ => c.value.as_str() == Some(x),
            }
        }
        Field::Category => {
            let ids: Vec<i64> = match &c.value {
                serde_json::Value::Array(a) => a.iter().filter_map(num).collect(),
                v => num(v).into_iter().collect(),
            };
            let hit = t.category_id.is_some_and(|id| ids.contains(&id));
            if c.op == Op::IsNot { !hit } else { hit }
        }
        Field::Amount => num_op(c.op, t.amount.abs(), &c.value),
        Field::Direction => (c.value.as_str() == Some("in")) == (t.amount > 0),
        Field::Keywords => {
            let hay = format!("{} {}", t.description, t.merchant.unwrap_or_default()).to_lowercase();
            let words: Vec<String> = match &c.value {
                serde_json::Value::Array(a) => a.iter().filter_map(|v| v.as_str()).map(str::to_lowercase).collect(),
                serde_json::Value::String(s) => s.split(',').map(|w| w.trim().to_lowercase()).filter(|w| !w.is_empty()).collect(),
                _ => Vec::new(),
            };
            let hit = words.iter().any(|w| hay.contains(w.as_str()));
            if c.op == Op::NotContains { !hit } else { hit }
        }
        Field::Date => {
            let v = c.value.as_str().unwrap_or_default();
            match c.op {
                Op::Before => t.date < v,
                Op::After => t.date > v,
                Op::Is | Op::Eq => t.date == v,
                Op::Between => c
                    .value
                    .as_array()
                    .is_some_and(|a| a.len() == 2 && a[0].as_str().zip(a[1].as_str()).is_some_and(|(lo, hi)| lo <= t.date && t.date <= hi)),
                Op::DayOfMonth => t.date.get(8..10).and_then(|d| d.parse::<i64>().ok()).is_some_and(|d| num_op(Op::Eq, d, &c.value)),
                _ => false,
            }
        }
    }
}

fn eval(n: &Node, t: &Ctx, rx: &mut std::slice::Iter<'_, Regex>) -> bool {
    // Evaluate every child so regexes are consumed in tree order, independent of short-circuiting.
    match n {
        Node::All { all } => all.iter().map(|c| eval(c, t, rx)).fold(true, |a, b| a & b),
        Node::Any { any } => any.iter().map(|c| eval(c, t, rx)).fold(false, |a, b| a | b),
        Node::Cond(c) => cond(c, t, rx),
    }
}

impl Compiled {
    pub fn matches(&self, t: &Ctx) -> bool {
        eval(&self.root, t, &mut self.regexes.iter())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx<'a>(desc: &'a str, amount: i64) -> Ctx<'a> {
        Ctx { description: desc, amount, account_id: "acc1", kind: "expense", date: "2026-03-15", ..Default::default() }
    }

    #[test]
    fn and_or_amounts_and_regex() {
        let r = compile(
            1,
            r#"{"all":[{"any":[{"field":"description","op":"contains","value":"costco"},{"field":"description","op":"matches","value":"^SAMS\\s*CLUB"}]},
                       {"field":"amount","op":"between","value":[5000,20000]},
                       {"field":"direction","op":"is","value":"out"}]}"#,
            r#"{"category":7}"#,
        )
        .unwrap();
        assert!(r.matches(&ctx("COSTCO WHSE #123", -10000)));
        assert!(r.matches(&ctx("sams  club 4410", -6000)));
        assert!(!r.matches(&ctx("COSTCO WHSE", -30000)), "outside the range");
        assert!(!r.matches(&ctx("COSTCO WHSE", 10000)), "a refund is money in");
        assert_eq!(r.actions.category, Some(7));
    }

    #[test]
    fn dates_keywords_and_limits() {
        let r = compile(
            2,
            r#"{"all":[{"field":"date","op":"day_of_month","value":15},{"field":"keywords","op":"any_of","value":"rent, lease"}]}"#,
            "{}",
        )
        .unwrap();
        assert!(r.matches(&ctx("ONLINE LEASE PAYMENT", -150000)));
        assert!(!r.matches(&ctx("GROCERY", -150000)));
        assert!(compile(3, r#"{"field":"description","op":"matches","value":"(unclosed"}"#, "{}").is_err());
        let deep = (0..12).fold(r#"{"field":"kind","op":"is","value":"expense"}"#.to_string(), |acc, _| format!(r#"{{"all":[{acc}]}}"#));
        assert!(compile(4, &deep, "{}").is_err(), "nesting is bounded");
        assert!(compile(5, r#"{"field":"nope","op":"is"}"#, "{}").is_err());
    }
}
