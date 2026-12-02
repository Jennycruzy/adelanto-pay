// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {LoanBook, IERC20} from "../src/LoanBook.sol";

/// forge script script/Deploy.s.sol --rpc-url celo --broadcast --private-key $DEPLOYER_PRIVATE_KEY
/// POOL is the lender's Altana wallet. Limits in cNGN base units (6 decimals).
contract Deploy is Script {
    function run() external returns (LoanBook book) {
        address pool = vm.envAddress("POOL");
        IERC20 usdt = IERC20(0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e);
        IERC20 cngn = IERC20(0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f);
        vm.startBroadcast();
        book = new LoanBook(
            pool,
            usdt,
            cngn,
            150, // 1.5% fee per loan
            12_500, // security: 125% of the debt
            11_000, // settle when security falls below 110%
            500e6, // smallest loan ₦500
            3_000e6, // largest loan ₦3,000
            10_000e6, // at most ₦10,000 paid out per day
            30 days
        );
        vm.stopBroadcast();
        console.log("LoanBook", address(book));
    }
}
