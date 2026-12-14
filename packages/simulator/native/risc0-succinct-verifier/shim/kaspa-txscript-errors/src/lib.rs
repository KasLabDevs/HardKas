//! Stand-in for rusty-kaspa's `kaspa-txscript-errors`. In the node, `R0Error::TxScript` wraps the error of
//! `dstack.pop_raw()`; here the simulator pops the stack itself, so this variant is never built inside the module.

use thiserror::Error;

#[derive(Error, PartialEq, Eq, Debug, Clone)]
pub enum TxScriptError {
    #[error("{0}")]
    Raised(String),
}
